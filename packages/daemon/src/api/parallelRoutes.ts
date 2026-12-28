import { basename } from "node:path";
import type {
  ParallelGroup,
  ParallelLaunch,
  ParallelRequest,
  ParallelRun,
  ParallelSlot,
} from "@codepiper/core/src/parallel";
import { GitFileError, GitUtils, validateFilePath, validateGitRef } from "../git/gitUtils";
import { compareGroup, compareText, reviewArchive } from "../git/parallelReview";
import { isProviderId } from "../providers/registry";
import type { RouteContext } from "./routes";
import { validateCwd } from "./validation";

type Context = Pick<RouteContext, "db" | "sessionManager">;
const headers = { "Cache-Control": "no-store" };

function error(message: string, status = 400) {
  return Response.json({ error: message }, { status, headers });
}

function groups(ctx: Context, id?: string): ParallelGroup[] {
  const runs = new Map<string, ParallelGroup>();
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
        baseCommit: meta.baseCommit,
        createdAt: meta.createdAt,
        repoRoot: checkout.repoRoot,
        members: [],
      };
      runs.set(meta.id, group);
    }
    group.members.push({
      id: row.id,
      index: meta.index,
      provider: row.provider,
      cwd: row.cwd,
      branch: checkout.branch,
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
  if (Object.keys(body).some((key) => !["cwd", "providers", "base", "label"].includes(key))) {
    return error("Use only cwd, providers, base and label. Each terminal accepts its own input.");
  }
  if (typeof body.cwd !== "string") return error("Specify a repository directory.");
  const location = validateCwd(body.cwd);
  if (!location.valid) return error(location.error ?? "Invalid directory.");
  const { providers, label, base } = body;
  if (
    !Array.isArray(providers) ||
    providers.length < 2 ||
    providers.length > 4 ||
    !providers.every((provider) => typeof provider === "string" && isProviderId(provider))
  ) {
    return error("Choose two to four supported providers.");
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
  return { cwd: body.cwd, providers, base, label: label?.trim() };
}

export async function handleLaunch(req: Request, ctx: Context) {
  const body = await parseLaunch(req);
  if (body instanceof Response) return body;
  const { providers, cwd } = body;
  const tools = [
    "git",
    "tmux",
    ...providers.map((provider) => (provider === "claude-code" ? "claude" : provider)),
  ];
  for (const name of new Set(tools)) {
    if (!Bun.which(name, { PATH: process.env.PATH, cwd }))
      return error(`${name} was not found on the daemon PATH. Run codepiper doctor.`, 422);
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
    return error("Choose a local Git working directory and a revision with a commit.", 422);
  }
  if (!ctx.sessionManager.canStart(providers.length)) {
    return error("Insufficient room for this run. Stop another session first.", 409);
  }

  const id = crypto.randomUUID();
  const run: ParallelRun = {
    id,
    label: body.label || basename(repoRoot),
    baseCommit,
    createdAt: new Date().toISOString(),
    providers,
  };
  const group: ParallelGroup = { ...run, repoRoot, members: [] };
  const failures: ParallelLaunch["failures"] = [];
  const slots = providers.map((provider, index) => ({
    provider,
    index,
    sessionId: crypto.randomUUID(),
    branch: `codepiper/${id.slice(0, 12)}/${index + 1}-${provider}`,
  }));
  const outcomes = await Promise.allSettled(
    slots.map(({ provider, index, sessionId, branch }) =>
      ctx.sessionManager.createSession({
        provider,
        cwd: repoRoot,
        sessionIdOverride: sessionId,
        parallel: { ...run, index },
        worktree: { createBranch: true, branch, startPoint: baseCommit, keep: true },
      })
    )
  );
  for (const [index, slot] of slots.entries()) {
    const outcome = outcomes[index];
    if (outcome?.status === "fulfilled") {
      const { id, cwd, status } = outcome.value;
      group.members.push({ id, cwd, status, index, provider: slot.provider, branch: slot.branch });
    } else {
      failures.push({
        index,
        branch: slot.branch,
        cwd: GitUtils.getWorktreePath(repoRoot, slot.sessionId),
      });
    }
  }
  if (group.members.length === 0) {
    return Response.json(
      { error: "No terminal started. Check git worktree list and codepiper doctor.", failures },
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
