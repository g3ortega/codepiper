export interface RetainedWorktree {
  cwd: string;
  state: "verified" | "missing" | "unverified" | "unknown";
  branch?: string;
  head?: string;
  /** Counts are optional. Git may group untracked and ignored directories. */
  counts?: { tracked: number; untracked: number; ignored: number };
}

export interface RetainedWorktrees {
  repoRoot: string;
  truncated: boolean;
  worktrees: RetainedWorktree[];
}
