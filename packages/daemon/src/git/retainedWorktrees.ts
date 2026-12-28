import { realpath } from "node:fs/promises";
import { basename } from "node:path";
import type { RetainedWorktree, RetainedWorktrees } from "@codepiper/core/src/retainedWorktrees";
import { GitUtils } from "./gitUtils";
import { isManagedWorktreePath, readWorktreeRegistry, verifyWorktree } from "./worktreeIdentity";

const MAX_CHECKOUTS = 32;
const CONCURRENCY = 4;
const DEADLINE_MS = 7000;

export async function inspectRetainedWorktrees(
  cwd: string,
  requestSignal?: AbortSignal
): Promise<RetainedWorktrees> {
  const deadline = AbortSignal.timeout(DEADLINE_MS);
  const signal = requestSignal ? AbortSignal.any([requestSignal, deadline]) : deadline;
  const root = await GitUtils.getRepoRoot(await realpath(cwd), signal);
  const source = await readWorktreeRegistry(root, signal);
  const worktrees: RetainedWorktree[] = [];
  let truncated = false;
  for (const path of source.entries.keys()) {
    if (!isManagedWorktreePath(source.repoRoot, path)) continue;
    if (worktrees.length === MAX_CHECKOUTS) {
      truncated = true;
      break;
    }
    worktrees.push({ cwd: path, state: "unknown" });
  }

  let next = 0;
  async function inspectNext() {
    while (!signal.aborted) {
      const entry = worktrees[next++];
      if (!entry) return;
      const candidate = { cwd: entry.cwd, id: basename(entry.cwd) };
      const identity = await verifyWorktree(source, candidate, signal);
      if (identity.state !== "verified") {
        entry.state = identity.state;
        continue;
      }
      if (identity.branch.length > 1024) continue;
      const { head, counts } = await Promise.allKeyed({
        head: GitUtils.getHead(entry.cwd, signal).catch(() => undefined),
        counts: GitUtils.getWorktreeCounts(entry.cwd, signal).catch(() => undefined),
      });
      if (!(head && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head))) continue;
      entry.state = "verified";
      entry.branch = identity.branch;
      entry.head = head;
      if (counts) entry.counts = counts;
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, worktrees.length) }, inspectNext));
  return { repoRoot: source.repoRoot, truncated: truncated || signal.aborted, worktrees };
}
