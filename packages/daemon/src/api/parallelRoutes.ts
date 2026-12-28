import { basename } from "node:path";
import { launchModelError } from "../../../core/src/launchModel";
import {
  isParallelLaunchId,
  PARALLEL_LAUNCH_HEADER,
  type ParallelGroup,
  type ParallelLaunch,
  type ParallelRequest,
  type ParallelRun,
  type ParallelRunSlot,
  type ParallelSlot,
} from "../../../core/src/parallel";
import { GitFileError, GitUtils, validateFilePath, validateGitRef } from "../git/gitUtils";
import { compareGroup, compareText, reviewArchive } from "../git/parallelReview";
import { bundledEffortError } from "../providers/codexCatalog";
import { isProviderId, providerCommand } from "../providers/registry";
import type { RouteContext } from "./routes";
import { validateCwd } from "./validation";

type Context = Pick<RouteContext, "db" | "sessionManager">;
const headers = { "Cache-Control": "no-store" };

function error(message: string, status = 400) {
  return Response.json({ error: message }, { status, headers });
}

function slotIdentity(run: ParallelRun, repoRoot: string, index: number, id: string) {
  const provider = run.providers[index];
  if (!provider) throw new Error("Invalid parallel slot");
  return {
    id,
    index,
    provider,
    branch: `codepiper/${run.id.slice(0, 12)}/${index + 1}-${provider}`,
    cwd: GitUtils.getWorktreePath(repoRoot, id),
  };
}

function groups(ctx: Context, id?: string): ParallelGroup[] {
  const runs = new Map<string, ParallelGroup & { slots: ParallelRunSlot[] }>();
  for (const { attempts, ...run } of ctx.db.parallelHistory.list(id)) {
    const slots = run.providers.map((provider, index): ParallelRunSlot => {
      const attempt = attempts.find((item) => item.index === index);
      if (!attempt) return { provider, index, state: "expired" };
      return { ...slotIdentity(run, run.repoRoot, index, attempt.id), state: attempt.state };
    });
    runs.set(run.id, { ...run, members: [], slots });
  }
  // Session registration may have committed just before the process exited.
  // Its row is authoritative, including for runs created before reservations.
  for (const row of ctx.db.listSessions({ parallel: id ?? true })) {
    const meta = row.metadata?.parallel as ParallelSlot | undefined;
    const checkout = row.metadata?.worktree as { branch: string; repoRoot: string } | undefined;
    if (!(meta && checkout && isProviderId(row.provider))) continue;
    let group = runs.get(meta.id);
    if (!group) {
      group = {
        id: meta.id,
        label: meta.label,
        providers: meta.providers,
        ...(meta.models && { models: meta.models }),
        baseCommit: meta.baseCommit,
        createdAt: meta.createdAt,
        repoRoot: checkout.repoRoot,
        members: [],
        slots: meta.providers.map((provider, index) => ({ provider, index, state: "unknown" })),
      };
      runs.set(meta.id, group);
    }
    const identity = {
      id: row.id,
      index: meta.index,
      provider: row.provider,
      cwd: row.cwd,
      branch: checkout.branch,
    };
    group.slots[meta.index] = { ...identity, state: "started" };
    group.members.push({
      ...identity,
      status: ctx.sessionManager.getSession(row.id)?.status ?? row.status,
    });
  }
  for (const group of runs.values()) group.members.sort((a, b) => a.index - b.index);
  return [...runs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function handleList(_req: Request, ctx: Context) {
  return Response.json({ groups: groups(ctx) }, { headers });
}

async function parseLaunch(req: Request): Promise<ParallelRequest | Response> {
  const body = (await req.json().catch(() => null)) as Partial<ParallelRequest> | null;
  if (!body || typeof body !== "object" || Array.isArray(body))
    return error("Expected a JSON object.");
  if (
    Object.keys(body).some((key) => !["cwd", "providers", "models", "base", "label"].includes(key))
  ) {
    return error(
      "Use only cwd, providers, models, base and label. Each terminal accepts its own input."
    );
  }
  if (typeof body.cwd !== "string") return error("Specify a repository directory.");
  const location = validateCwd(body.cwd);
  if (!location.valid) return error(location.error ?? "Invalid directory.");
  const { providers, models, label, base } = body;
  if (
    !Array.isArray(providers) ||
    providers.length < 2 ||
    providers.length > 4 ||
    !providers.every((provider) => typeof provider === "string" && isProviderId(provider))
  ) {
    return error("Choose two to four supported providers.");
  }
  if (models !== undefined) {
    if (!Array.isArray(models) || models.length !== providers.length) {
      return error("Supply one model setting per terminal. Use null for the provider default.");
    }
    for (const [index, provider] of providers.entries()) {
      const choice = models[index];
      if (choice === null) continue;
      if (
        !choice ||
        typeof choice !== "object" ||
        Array.isArray(choice) ||
        Object.keys(choice).some((key) => key !== "model" && key !== "effort") ||
        (choice.model === undefined && choice.effort === undefined)
      ) {
        return error("Each model setting must contain a model or effort, or be null.");
      }
      const issue = launchModelError(provider, choice);
      if (issue) return error(`Terminal ${index + 1}: ${issue}`);
    }
  }
  if (
    label !== undefined &&
    (typeof label !== "string" ||
      label.length > 80 ||
      Bun.stripANSI(label) !== label ||
      /[\p{Cc}]/u.test(label))
  ) {
    return error("Use up to 80 printable characters for the run name.");
  }
  if (base !== undefined) {
    if (typeof base !== "string") return error("Supply one starting revision.");
    try {
      validateGitRef(base);
    } catch {
      return error("Supply one starting revision.");
    }
  }
  return {
    cwd: body.cwd,
    providers,
    ...(models?.some(Boolean) && { models }),
    base,
    label: label?.trim(),
  };
}

export async function handleLaunch(req: Request, ctx: Context) {
  const launchId = req.headers.get(PARALLEL_LAUNCH_HEADER) ?? undefined;
  if (launchId !== undefined && !isParallelLaunchId(launchId))
    return error(`Use a lowercase UUID v4 for ${PARALLEL_LAUNCH_HEADER}.`);
  const body = await parseLaunch(req);
  if (body instanceof Response) return body;

  // A competing request can reserve the ID during our asynchronous Git checks.
  function conflict() {
    if (!launchId) return;
    const runId = ctx.db.parallelHistory.runIdForLaunch(launchId);
    if (runId)
      return Response.json(
        {
          error: `Launch already recorded. Check history with codepiper parallel show ${runId}`,
          runId,
        },
        { status: 409, headers }
      );
  }
  const recorded = conflict();
  if (recorded) return recorded;

  const { providers, cwd, models } = body;
  if (models) {
    const issues = await Promise.all(
      providers.map((provider, i) => bundledEffortError(provider, models[i]))
    );
    const index = issues.findIndex(Boolean);
    if (index !== -1) return conflict() ?? error(`Terminal ${index + 1}: ${issues[index]}`);
  }
  const tools = ["git", "tmux", ...providers.map(providerCommand)];
  for (const name of new Set(tools)) {
    if (!Bun.which(name, { PATH: process.env.PATH, cwd }))
      return (
        conflict() ?? error(`${name} was not found on the daemon PATH. Run codepiper doctor.`, 422)
      );
  }

  let repoRoot: string;
  let baseCommit: string;
  let dirtySource: boolean;
  try {
    repoRoot = await GitUtils.getRepoRoot(cwd);
    ({ baseCommit, dirtySource } = await Promise.allKeyed({
      baseCommit: GitUtils.resolveCommit(repoRoot, body.base ?? "HEAD"),
      dirtySource: GitUtils.hasUncommittedChanges(repoRoot),
    }));
  } catch {
    return (
      conflict() ?? error("Choose a local Git working directory and a revision with a commit.", 422)
    );
  }
  if (!ctx.sessionManager.canStart(providers.length)) {
    return conflict() ?? error("Insufficient room for this run. Stop another session first.", 409);
  }

  const id = crypto.randomUUID();
  const run: ParallelRun = {
    id,
    label: body.label || basename(repoRoot),
    baseCommit,
    createdAt: new Date().toISOString(),
    providers,
    ...(body.models && { models: body.models }),
  };
  const slots = providers.map((_, index) =>
    slotIdentity(run, repoRoot, index, crypto.randomUUID())
  );
  const plan = { ...run, repoRoot, ...(launchId && { launchId }) };
  try {
    ctx.db.parallelHistory.reserve(
      plan,
      slots.map((slot) => slot.id)
    );
  } catch {
    return conflict() ?? error("Could not save the run. No terminals were launched.", 500);
  }

  const outcomes = await Promise.allSettled(
    slots.map(async (slot) => {
      let failed = true;
      try {
        const session = await ctx.sessionManager.createSession({
          provider: slot.provider,
          ...run.models?.[slot.index],
          cwd: repoRoot,
          sessionIdOverride: slot.id,
          parallel: { ...run, index: slot.index },
          worktree: { createBranch: true, branch: slot.branch, startPoint: baseCommit, keep: true },
        });
        failed = false;
        return session;
      } finally {
        ctx.db.parallelHistory.finish(slot.id, failed);
      }
    })
  );
  const failures: ParallelLaunch["failures"] = [];
  const group: ParallelGroup = { ...plan, members: [], slots: [] };
  for (const [index, slot] of slots.entries()) {
    const outcome = outcomes[index];
    if (outcome?.status === "fulfilled") {
      group.members.push({ ...slot, status: outcome.value.status });
      group.slots?.push({ ...slot, state: "started" });
    } else {
      failures.push({ index, branch: slot.branch, cwd: slot.cwd });
      group.slots?.push({ ...slot, state: "failed" });
    }
  }
  if (group.members.length === 0) {
    return Response.json(
      {
        error: "No terminal started. Check the run and codepiper doctor.",
        group,
        failures,
        dirtySource,
      },
      { status: 500, headers }
    );
  }
  return Response.json({ group, failures, dirtySource } satisfies ParallelLaunch, {
    status: failures.length ? 207 : 201,
    headers,
  });
}

export async function handleCompare(_req: Request, ctx: Context, id: string) {
  const group = groups(ctx, id)[0];
  if (!group) return error("Run not found. Check session retention.", 404);
  return Response.json(await compareGroup(group), { headers });
}

export async function handlePatch(req: Request, ctx: Context, id: string) {
  const group = groups(ctx, id)[0];
  if (!group) return error("Run not found.", 404);
  const params = new URL(req.url).searchParams;
  const left = params.get("left") ?? "base";
  const right = params.get("right");
  const path = params.get("path");
  if (!(right && path)) return error("Supply right and path.");
  try {
    validateFilePath(path);
  } catch {
    return error("Use a repository-relative file path.");
  }
  try {
    return Response.json(await compareText(group, left, right, path), { headers });
  } catch (err) {
    return err instanceof GitFileError
      ? error(err.message, err.status)
      : error("Cannot read both checkouts. Refresh the run.", 422);
  }
}

export async function handleArchive(_req: Request, ctx: Context, id: string) {
  const group = groups(ctx, id)[0];
  if (!group) return error("Run not found.", 404);
  const bytes = await reviewArchive(await compareGroup(group));
  return new Response(bytes, {
    headers: {
      ...headers,
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="codepiper-${id.slice(0, 12)}.zip"`,
    },
  });
}
