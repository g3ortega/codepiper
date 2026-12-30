import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { type KnownProviderId, SUPPORTED_PROVIDERS } from "../../../core";
import { type LaunchModel, launchModelError, modelLabel } from "../../../core/src/launchModel";
import {
  isRecordedParallelFailure,
  type ParallelComparison,
  type ParallelGroup,
  type ParallelLaunch,
  type ParallelPatch,
} from "../../../core/src/parallel";
import { isLaunchId, LAUNCH_HEADER } from "../../../core/src/sessionLaunch";
import {
  daemonFetch,
  daemonJson,
  getSocketPath,
  readErrorJson,
  readJson,
  responseErrorMessage,
} from "../lib/api";
import { checkLaunchModels } from "./model";

export const parallelHelp = `Usage: codepiper parallel <command> [options]

  start  -p codex -p opencode [-d <repo>] [--base <ref>] [--label <name>] [--launch-id <uuid-v4>]
  list   [--launch-id <uuid-v4>]
  show   <run-id>
  diff   <run-id> --path <tracked-file> --right <number> [--left <number|base>]
  report <run-id> --out <new.zip>

Choose 2–4 providers, including repeats (${SUPPORTED_PROVIDERS.join(", ")}).
Put --model <id> or --effort <level> after the -p it applies to. For example,
  codepiper parallel start -p claude-code --model sonnet -p codex --effort high
Only committed files are checked out. Worktrees stay on disk after stop.
Attach to each terminal to confirm trust and enter a task.
Show includes failed starts, retained checkouts and tracked changes since launch.
Use a fresh lowercase UUID v4 for each new launch. After a lost reply, look it up
with list --launch-id before retrying. Only updated daemons reject duplicate IDs,
and only while they retain the run history.
Diff accepts one-based candidate numbers. The left side defaults to the starting commit.
The ZIP lists filenames and counts. It excludes source text and terminal output.
All commands support --socket /path/to/socket and --json.`;

export function parseParallel(args: string[]) {
  const { values, positionals, tokens } = parseArgs({
    args,
    tokens: true,
    allowPositionals: true,
    strict: true,
    options: {
      provider: { type: "string", short: "p", multiple: true },
      model: { type: "string", multiple: true },
      effort: { type: "string", multiple: true },
      dir: { type: "string", short: "d" },
      base: { type: "string" },
      label: { type: "string" },
      "launch-id": { type: "string" },
      left: { type: "string" },
      right: { type: "string" },
      path: { type: "string" },
      out: { type: "string" },
      socket: { type: "string", short: "s" },
      json: { type: "boolean" },
    },
  });
  if (values.socket !== undefined && !values.socket.trim())
    throw new Error("--socket requires a value");
  const [action = "list", id] = positionals;
  const options: Record<string, string[]> = {
    list: ["launch-id"],
    start: ["provider", "model", "effort", "dir", "base", "label", "launch-id"],
    show: [],
    diff: ["left", "right", "path"],
    report: ["out"],
  };
  if (!Object.hasOwn(options, action)) throw new Error(parallelHelp);
  for (const key of Object.keys(values)) {
    if (key !== "json" && key !== "socket" && !options[action]?.includes(key))
      throw new Error(`--${key} is not valid for ${action}`);
  }
  if (tokens.filter((token) => token.kind === "option" && token.name === "launch-id").length > 1)
    throw new Error("Supply --launch-id only once.");
  if (values["launch-id"] !== undefined && !isLaunchId(values["launch-id"]))
    throw new Error("Supply a lowercase UUID v4 for --launch-id.");
  if (action === "list" || action === "start") {
    if (positionals.length > 1)
      throw new Error("Unexpected argument. Enter tasks in the individual terminals.");
  } else if (!(id && /^[a-f0-9-]{36}$/.test(id)) || positionals.length !== 2) {
    throw new Error("Supply the full run ID from codepiper parallel list.");
  }
  const providers = values.provider ?? [];
  if (
    action === "start" &&
    (providers.length < 2 ||
      providers.length > 4 ||
      !providers.every((item) => SUPPORTED_PROVIDERS.includes(item as KnownProviderId)))
  ) {
    throw new Error(`Choose two to four providers with -p (${SUPPORTED_PROVIDERS.join(", ")}).`);
  }
  if (action === "report" && !values.out) throw new Error("Supply --out <new.zip>.");
  if (action === "diff" && !(values.path && values.right))
    throw new Error("Supply --path <file> and --right <number>.");
  const choices: (LaunchModel | null)[] = [];
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    if (token.name === "provider") choices.push(null);
    if (token.name !== "model" && token.name !== "effort") continue;
    const i = choices.length - 1;
    const provider = providers[i];
    if (!provider) throw new Error(`Place --${token.name} after its provider (-p).`);
    const choice = choices[i] ?? {};
    if (choice[token.name] !== undefined)
      throw new Error(`Supply --${token.name} only once per provider.`);
    choice[token.name] = token.value ?? "";
    choices[i] = choice;
    const issue = launchModelError(provider, choice);
    if (issue) throw new Error(issue);
  }
  const models = choices.some(Boolean) ? choices : undefined;
  return { action, id, providers, values, models };
}

function heading(group: ParallelGroup) {
  const gaps = group.slots
    ?.filter((slot) => slot.state !== "started")
    .map((slot) => `${slot.index + 1}. ${slot.provider} ${slot.state}`);
  console.log(
    `${group.id}  ${JSON.stringify(group.label)}  ${group.baseCommit.slice(0, 12)}  ${group.members.length}/${group.providers.length} sessions${gaps?.length ? `  ${gaps.join(", ")}` : ""}`
  );
}

function summary(group: ParallelComparison) {
  heading(group);
  for (const [index, provider] of group.providers.entries()) {
    const slot = group.slots?.[index];
    const member = group.members.find((entry) => entry.index === index);
    const item = member ?? group.retained?.find((entry) => entry.index === index);
    const state = member ? `${member.status}  ${member.id}` : (slot?.state ?? "unknown");
    const checkout = slot?.checkout ? `  checkout ${slot.checkout}` : "";
    console.log(`\n${index + 1}. ${provider}  ${state}${checkout}`);
    const choice = modelLabel(group.models?.[index]);
    if (choice) console.log(`   Requested: ${choice}`);
    if (slot?.cwd || item) console.log(`   ${JSON.stringify(slot?.cwd ?? item?.cwd)}`);
    if (!item) {
      if (slot?.branch) console.log(`   ${slot.branch}`);
      continue;
    }
    if (!member) console.log("   Retained worktree only. No terminal history.");
    if (item.error) {
      console.log(`   ${item.error}`);
      continue;
    }
    console.log(`   ${JSON.stringify(item.currentBranch)} @ ${item.head?.slice(0, 12)}`);
    for (const file of item.files) {
      const delta = file.binary ? "binary" : `+${file.additions} -${file.deletions}`;
      console.log(`   ${file.status} ${JSON.stringify(file.path)} ${delta}`);
    }
    for (const file of item.untracked) console.log(`   ? ${JSON.stringify(file)}`);
    if (!(item.untracked.length || item.files.length)) console.log("   No changes since launch.");
  }
  console.log(`\n${group.overlaps.length} shared paths`);
  for (const entry of group.overlaps) {
    console.log(
      `   ${JSON.stringify(entry.path)}  candidates ${entry.indexes.map((i) => i + 1).join(", ")}`
    );
  }
}

function side(group: ParallelGroup, value: string) {
  const member = group.members.find((candidate) => String(candidate.index + 1) === value);
  if (member) return member.id;
  const slot = group.slots?.find((item) => String(item.index + 1) === value);
  if (slot?.id && (slot.state === "failed" || slot.state === "interrupted")) return slot.id;
  throw new Error("Choose an available candidate number from codepiper parallel show.");
}

async function readLaunch(response: Response): Promise<ParallelLaunch> {
  if (response.ok) return readJson<ParallelLaunch>(response);
  const data = await readErrorJson(response);
  if (response.status === 500 && isRecordedParallelFailure(data)) return data;
  throw new Error(responseErrorMessage(response, data));
}

export async function runParallelCommand(args: string[]) {
  const { action, id, values, providers, models } = parseParallel(args);
  const connection = { socket: values.socket ?? getSocketPath() };
  const launchId = values["launch-id"];
  if (action === "list") {
    const data = await daemonJson<{ groups: ParallelGroup[] }>("/parallel", connection);
    if (launchId) data.groups = data.groups.filter((group) => group.launchId === launchId);
    if (values.json) console.log(JSON.stringify(data));
    else if (data.groups.length) for (const group of data.groups) heading(group);
    else if (launchId)
      console.log(
        "No retained run matches this launch ID. Check codepiper parallel list before retrying."
      );
    else console.log("No parallel runs yet. Try codepiper parallel start -p codex -p opencode.");
    return;
  }
  if (action === "start") {
    if (models) await checkLaunchModels(connection.socket, providers, models);
    const response = await daemonFetch("/parallel", {
      ...connection,
      method: "POST",
      acceptedStatus: 500,
      headers: {
        "Content-Type": "application/json",
        ...(launchId ? { [LAUNCH_HEADER]: launchId } : {}),
      },
      body: JSON.stringify({
        cwd: resolve(values.dir ?? "."),
        providers,
        models,
        label: values.label,
        base: values.base,
      }),
    });
    const result = await readLaunch(response);
    if (values.json) console.log(JSON.stringify(result));
    else {
      heading(result.group);
      if (result.dirtySource) console.log("Uncommitted changes stayed in the source checkout.");
      for (const member of result.group.members) {
        console.log(
          `${member.index + 1}. ${member.provider}  ${member.branch}\n   ${JSON.stringify(member.cwd)}\n   codepiper attach ${member.id}`
        );
      }
      for (const failure of result.failures) {
        console.error(
          `Candidate ${failure.index + 1} did not start. Check ${JSON.stringify(failure.cwd)} and git worktree list.`
        );
      }
      if (result.group.members.length)
        console.log("Check each terminal for prompts. Worktrees stay on disk.");
      else console.error("No terminal started. Inspect this run before trying again.");
      console.log(`codepiper parallel show ${result.group.id}`);
    }
    if (result.failures.length) process.exitCode = 1;
    return;
  }
  const path = `/parallel/${id}`;
  if (action === "report" && values.out) {
    const response = await daemonFetch(`${path}/report.zip`, connection);
    const file = resolve(values.out);
    await writeFile(file, await response.bytes(), { flag: "wx", mode: 0o600 });
    console.log(
      values.json
        ? JSON.stringify({ file })
        : `Saved filenames and counts to ${JSON.stringify(file)}`
    );
    return;
  }
  if (action === "diff" && values.right && values.path) {
    const { groups } = await daemonJson<{ groups: ParallelGroup[] }>("/parallel", connection);
    const group = groups.find((item) => item.id === id);
    if (!group) throw new Error("Run not found.");
    const query = new URLSearchParams({
      left: values.left && values.left !== "base" ? side(group, values.left) : "base",
      right: side(group, values.right),
      path: values.path,
    });
    const data = await daemonJson<ParallelPatch>(`${path}/diff?${query}`, connection);
    if (values.json) console.log(JSON.stringify(data));
    else if (data.patch) process.stdout.write(Bun.stripANSI(data.patch));
    else
      console.log(
        data.leftExists === data.rightExists ? "Same file text." : "Empty file added or removed."
      );
    return;
  }
  const data = await daemonJson<ParallelComparison>(path, connection);
  if (values.json) console.log(JSON.stringify(data));
  else summary(data);
}
