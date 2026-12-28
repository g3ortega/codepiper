import { lstat, realpath } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import type { SessionHandle } from "@codepiper/core";
import { GitUtils } from "./gitUtils";

type Registry = Awaited<ReturnType<typeof readWorktreeRegistry>>;
type Identity =
  { state: "verified"; branch: string } | { state: "missing" | "unknown" | "unverified" };

// Git records physical paths. macOS also exposes its temporary directories under /tmp and /var.
function systemPath(location: string) {
  return process.platform === "darwin" && /^\/(?:tmp|var)\//.test(location)
    ? `/private${location}`
    : location;
}

export function isManagedWorktreePath(repoRoot: string, cwd: string, id = basename(cwd)) {
  return (
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) &&
    systemPath(cwd) === GitUtils.getWorktreePath(systemPath(repoRoot), id)
  );
}

export async function readWorktreeRegistry(directory: string, signal?: AbortSignal) {
  const repoRoot = systemPath(directory);
  if (
    !isAbsolute(repoRoot) ||
    (await realpath(repoRoot)) !== repoRoot ||
    (await GitUtils.getRepoRoot(repoRoot, signal)) !== repoRoot
  ) {
    throw new Error("Could not verify the source repository.");
  }
  const { common, entries } = await Promise.allKeyed({
    common: GitUtils.getCommonDirectory(repoRoot, signal),
    entries: GitUtils.listWorktrees(repoRoot, signal),
  });
  return { repoRoot, common, entries };
}

export async function verifyWorktree(
  source: Registry,
  candidate: { id: string; cwd: string; requiredBranch?: string },
  signal?: AbortSignal
): Promise<Identity> {
  const cwd = systemPath(candidate.cwd);
  if (!isManagedWorktreePath(source.repoRoot, cwd, candidate.id)) return { state: "unverified" };
  const directory = await lstat(cwd).catch((error) => (error.code === "ENOENT" ? null : undefined));
  if (directory === null) return { state: "missing" };
  if (directory === undefined) return { state: "unknown" };
  const registration = source.entries.get(cwd);
  if (
    !(directory.isDirectory() && registration) ||
    registration.prunable ||
    (candidate.requiredBranch !== undefined && registration.branch !== candidate.requiredBranch)
  )
    return { state: "unverified" };

  try {
    if ((await realpath(cwd)) !== cwd || !(await lstat(join(cwd, ".git"))).isFile()) {
      return { state: "unverified" };
    }
    const { root, common, branch } = await Promise.allKeyed({
      root: GitUtils.getRepoRoot(cwd, signal),
      common: GitUtils.getCommonDirectory(cwd, signal),
      branch: GitUtils.getCurrentBranch(cwd, signal),
    });
    return root === cwd && common === source.common && branch === (registration.branch ?? "HEAD")
      ? { state: "verified", branch }
      : { state: "unverified" };
  } catch (error) {
    const missingMarker = error instanceof Error && "code" in error && error.code === "ENOENT";
    return { state: missingMarker ? "unverified" : "unknown" };
  }
}

export class WorktreeIdentityError extends Error {
  constructor(missing = false) {
    super(
      missing
        ? "Session worktree is missing. Check git worktree list in the source repository."
        : "Could not verify the session worktree. Check git worktree list in the source repository."
    );
  }
}

export async function verifySessionWorktree(
  session: Pick<SessionHandle, "id" | "cwd" | "metadata">
): Promise<void> {
  const { metadata, cwd, id } = session;
  if (metadata?.worktree === undefined && metadata?.parallel === undefined) return;
  const saved = metadata?.worktree;
  if (
    !saved ||
    typeof saved !== "object" ||
    !("repoRoot" in saved) ||
    typeof saved.repoRoot !== "string" ||
    !isManagedWorktreePath(saved.repoRoot, cwd, id)
  ) {
    throw new WorktreeIdentityError();
  }
  const recordedPath = "worktreePath" in saved ? saved.worktreePath : cwd;
  if (typeof recordedPath !== "string" || systemPath(recordedPath) !== systemPath(cwd)) {
    throw new WorktreeIdentityError();
  }
  const signal = AbortSignal.timeout(5000);
  const source = await readWorktreeRegistry(saved.repoRoot, signal).catch(() => undefined);
  if (!source) throw new WorktreeIdentityError();
  const result = await verifyWorktree(source, { id, cwd }, signal);
  if (result.state !== "verified") throw new WorktreeIdentityError(result.state === "missing");
}
