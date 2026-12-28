import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { type KnownProviderId, SUPPORTED_PROVIDERS } from "@codepiper/core";
import type {
  ParallelComparison,
  ParallelGroup,
  ParallelLaunch,
  ParallelPatch,
} from "@codepiper/core/src/parallel";
import { daemonFetch, daemonJson, daemonPost, getSocketPath } from "../lib/api";

export const parallelHelp = `Usage: codepiper parallel <command> [options]

  start  -p codex -p opencode [-d <repo>] [--base <ref>] [--label <name>]
  list
  show   <run-id>
  diff   <run-id> --path <tracked-file> --right <number> [--left <number|base>]
  report <run-id> --out <new.zip>

Choose 2–4 providers, including repeats (${SUPPORTED_PROVIDERS.join(", ")}).
Only committed files are checked out. Worktrees stay on disk after stop.
Attach to each terminal to confirm trust and enter a task.
Show includes tracked changes since launch and names of untracked files.
Diff accepts one-based candidate numbers. The left side defaults to the starting commit.
The ZIP lists filenames and counts. It excludes source text and terminal output.
All commands support --socket /path/to/socket and --json.`;

export function parseParallel(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      provider: { type: "string", short: "p", multiple: true },
      dir: { type: "string", short: "d" },
      base: { type: "string" },
      label: { type: "string" },
      left: { type: "string" },
      right: { type: "string" },
      path: { type: "string" },
      out: { type: "string" },
      socket: { type: "string", short: "s" },
      json: { type: "boolean" },
    },
  });
  const [action = "list", id] = positionals;
  const options: Record<string, string[]> = {
    list: [],
    start: ["provider", "dir", "base", "label"],
    show: [],
    diff: ["left", "right", "path"],
    report: ["out"],
  };
  if (!Object.hasOwn(options, action)) throw new Error(parallelHelp);
  for (const key of Object.keys(values)) {
    if (key !== "json" && key !== "socket" && !options[action]?.includes(key))
      throw new Error(`--${key} is not valid for ${action}`);
  }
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
  return { action, id, providers, values };
}

function heading(group: ParallelGroup) {
  console.log(
    `${group.id}  ${JSON.stringify(group.label)}  ${group.baseCommit.slice(0, 12)}  ${group.members.length}/${group.providers.length} sessions`
  );
}

function summary(group: ParallelComparison) {
  heading(group);
  for (const item of group.members) {
    console.log(
      `\n${item.index + 1}. ${item.provider}  ${item.status}  ${item.id}\n   ${JSON.stringify(item.cwd)}`
    );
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
  if (!member)
    throw new Error("Choose an available candidate number from codepiper parallel show.");
  return member.id;
}

export async function runParallelCommand(args: string[]) {
  const { action, id, values, providers } = parseParallel(args);
  const connection = { socket: values.socket ?? getSocketPath() };
  if (action === "list") {
    const data = await daemonJson<{ groups: ParallelGroup[] }>("/parallel", connection);
    if (values.json) console.log(JSON.stringify(data));
    else if (data.groups.length) for (const group of data.groups) heading(group);
    else console.log("No parallel runs yet. Try codepiper parallel start -p codex -p opencode.");
    return;
  }
  if (action === "start") {
    const result = await daemonPost<ParallelLaunch>(
      "/parallel",
      {
        cwd: resolve(values.dir ?? "."),
        providers,
        label: values.label,
        base: values.base,
      },
      connection
    );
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
      console.log(
        `Check each terminal for prompts. Worktrees stay on disk.\ncodepiper parallel show ${result.group.id}`
      );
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
