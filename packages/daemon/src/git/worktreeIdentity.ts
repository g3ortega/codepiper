import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { SessionHandle } from "../../../core";
import { GitUtils } from "./gitUtils";

type Registry = Awaited<ReturnType<typeof readWorktreeRegistry>>;
type Identity =
  { state: "verified"; branch: string } | { state: "missing" | "unknown" | "unverified" };

// Git records physical paths. macOS also exposes its temporary directories under /tmp and /var,
// and finds an accented name in either Unicode form. Git can record another form than the disk has.
function systemPath(location: string) {
  if (process.platform !== "darwin") return location;
  return location.normalize("NFC").replace(/^\/(?=(?:tmp|var)\/)/, "/private/");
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
    systemPath(await realpath(repoRoot)) !== repoRoot ||
    systemPath(await GitUtils.getRepoRoot(repoRoot, signal)) !== repoRoot
  ) {
    throw new Error("Could not verify the source repository.");
  }
  const { common, listed } = await Promise.allKeyed({
    common: GitUtils.getCommonDirectory(repoRoot, signal),
    listed: GitUtils.listWorktrees(repoRoot, signal),
  });
  const entries = new Map([...listed].map(([location, entry]) => [systemPath(location), entry]));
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
    if (systemPath(await realpath(cwd)) !== cwd || !(await lstat(join(cwd, ".git"))).isFile()) {
      return { state: "unverified" };
    }
    const { root, common, branch } = await Promise.allKeyed({
      root: GitUtils.getRepoRoot(cwd, signal),
      common: GitUtils.getCommonDirectory(cwd, signal),
      branch: GitUtils.getCurrentBranch(cwd, signal),
    });
    return systemPath(root) === cwd &&
      common === source.common &&
      branch === (registration.branch ?? "HEAD")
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
) {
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
  return { branch: result.branch, common: source.common };
}

export class CheckoutRestoreError extends Error {}

// Only a successful CodePiper cleanup leaves this receipt. A user-removed or
// replaced checkout must never become an invitation to write files there.
export async function prepareResumeCheckout(session: SessionHandle) {
  const { cwd, metadata } = session;
  const info = metadata?.worktree;
  const receipt = metadata?.releasedWorktree;
  if (!receipt || metadata?.parallel) {
    await verifySessionWorktree(session);
    return;
  }
  if (
    !info ||
    typeof info !== "object" ||
    !("repoRoot" in info) ||
    typeof info.repoRoot !== "string" ||
    !("worktreePath" in info) ||
    info.worktreePath !== cwd ||
    !isManagedWorktreePath(info.repoRoot, cwd, session.id) ||
    typeof receipt !== "object" ||
    !("branch" in receipt) ||
    typeof receipt.branch !== "string" ||
    !("branch" in info) ||
    info.branch !== receipt.branch ||
    !("head" in receipt) ||
    typeof receipt.head !== "string" ||
    !("common" in receipt)
  )
    throw new WorktreeIdentityError();
  const { branch, head, common } = receipt;
  const source = await readWorktreeRegistry(info.repoRoot, AbortSignal.timeout(5000)).catch(
    () => undefined
  );
  if (!source || source.common !== common) throw new WorktreeIdentityError();
  const target = systemPath(cwd);
  const state = await verifyWorktree(source, { id: session.id, cwd, requiredBranch: branch });
  if (state.state === "missing") {
    if (
      source.entries.has(target) ||
      systemPath(await realpath(dirname(target)).catch(() => "")) !== dirname(target)
    )
      throw new CheckoutRestoreError(
        "The saved worktree location changed. Check git worktree list before resuming."
      );
    if ([...source.entries.values()].some((item) => item.branch === branch))
      throw new CheckoutRestoreError(
        `Branch ${branch} is checked out elsewhere. Check git worktree list before resuming.`
      );
    const current = await GitUtils.localBranchHead(source.repoRoot, branch);
    if (!current || current !== head)
      throw new CheckoutRestoreError(
        `Branch ${branch} ${current ? "moved" : "is missing"}. Check the branch in the source repository before resuming.`
      );
    await GitUtils.createWorktree({
      repoPath: source.repoRoot,
      worktreePath: target,
      branch,
      createBranch: false,
    });
  } else if (state.state !== "verified") throw new WorktreeIdentityError();
  const restored = await verifySessionWorktree(session);
  if (
    restored?.branch !== branch ||
    restored.common !== common ||
    // An earlier attempt can have restored it, and someone can have committed there since.
    (state.state === "missing" && (await GitUtils.getHead(target)) !== head)
  )
    throw new CheckoutRestoreError(
      "The checkout changed during restore. Inspect the worktree before resuming."
    );
}
