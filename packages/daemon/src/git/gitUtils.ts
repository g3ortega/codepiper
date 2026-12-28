import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import * as path from "node:path";

export interface GitStatusEntry {
  path: string;
  indexStatus: string;
  workTreeStatus: string;
  isUntracked: boolean;
  isRenamed: boolean;
  origPath?: string;
}

export interface GitLogEntry {
  hash: string;
  shortHash: string;
  author: string;
  email: string;
  date: string;
  message: string;
}

export interface GitDiffStatEntry {
  path: string;
  additions: number;
  deletions: number;
  status: string;
  origPath?: string;
  binary?: boolean;
}

const OUTPUT_LIMIT = 8 * 1024 * 1024;
const TEXT_LIMIT = 2 * 1024 * 1024;
const DIFF_OPTIONS = ["--no-ext-diff", "--no-textconv", "--no-color", "--find-renames"];

export class GitFileError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 413 | 415
  ) {
    super(message);
  }
}

async function runGit(args: string[], cwd: string, maxBuffer = OUTPUT_LIMIT, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const proc = Bun.spawn(["git", "--literal-pathspecs", "-C", cwd, ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: args[0] === "worktree" ? 120_000 : 30_000,
    maxBuffer,
    signal,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
  });
  const { bytes, stderr, exitCode } = await Promise.allKeyed({
    bytes: new Response(proc.stdout).bytes(),
    stderr: new Response(proc.stderr).text(),
    exitCode: proc.exited,
  });
  signal?.throwIfAborted();
  if (bytes.length > maxBuffer) throw new Error("Git output exceeded the size limit");
  return {
    bytes,
    get stdout() {
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString("utf8");
    },
    stderr: stderr.trim() || (proc.signalCode ? `git stopped by ${proc.signalCode}` : ""),
    exitCode,
  };
}

async function runGitOrThrow(
  args: string[],
  cwd: string,
  errorPrefix?: string,
  signal?: AbortSignal
): Promise<string> {
  const result = await runGit(args, cwd, OUTPUT_LIMIT, signal);
  if (result.exitCode !== 0) {
    const prefix = errorPrefix ?? `git ${args[0]} failed`;
    throw new Error(`${prefix}: ${result.stderr || `exit code ${result.exitCode}`}`);
  }
  return result.stdout;
}

async function line(args: string[], cwd: string, prefix?: string, signal?: AbortSignal) {
  return (await runGitOrThrow(args, cwd, prefix, signal)).replace(/\n$/, "");
}

function checkSize(size: number, max: number) {
  if (!Number.isSafeInteger(size) || size < 0 || size > max) {
    throw new GitFileError(`File too large (max ${max} bytes)`, 413);
  }
}

async function workingFile(cwd: string, file: string, max: number): Promise<Uint8Array> {
  const root = await realpath(cwd);
  const absolute = path.join(root, file);
  const dir = path.dirname(absolute);
  const missing = new GitFileError("Working file unavailable", 404);
  if ((await realpath(dir).catch(() => null)) !== dir) throw missing;
  const listed = await runGitOrThrow(
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", file],
    root
  );
  if (!listed.split("\0").includes(file)) throw missing;
  const handle = await open(
    absolute,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  ).catch(() => null);
  if (!handle) throw missing;
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw missing;
    checkSize(info.size, max);
    const bytes = new Uint8Array(info.size + 1);
    let used = 0;
    while (used < bytes.length) {
      const { bytesRead } = await handle.read(bytes, used, bytes.length - used, used);
      if (bytesRead === 0) break;
      used += bytesRead;
    }
    if (used !== info.size)
      throw new GitFileError("File changed while reading. Refresh to retry.", 404);
    return bytes.subarray(0, used);
  } finally {
    await handle.close();
  }
}

// With -z, paths can contain any byte other than NUL, including tabs and newlines.
// Git emits all raw change records first, followed by their numstat records.
function parseChanges(output: string): GitDiffStatEntry[] {
  const fields = output.split("\0");
  const changes: GitDiffStatEntry[] = [];
  let i = 0;
  while (fields[i]?.startsWith(":")) {
    const kind = fields[i++]?.split(" ").at(-1)?.[0];
    const origPath = kind === "R" || kind === "C" ? fields[i++] : undefined;
    const file = fields[i++];
    if (!(kind && file)) throw new Error("Incomplete Git change record");
    changes.push({
      path: file,
      status: kind,
      additions: 0,
      deletions: 0,
      ...(origPath && { origPath }),
    });
  }
  for (const entry of changes) {
    const record = fields[i++] ?? "";
    const first = record.indexOf("\t");
    const second = record.indexOf("\t", first + 1);
    const added = record.slice(0, first);
    const removed = record.slice(first + 1, second);
    let file = record.slice(second + 1);
    if (!file) {
      if (fields[i++] !== entry.origPath) throw new Error("Git rename metadata mismatch");
      file = fields[i++] ?? "";
    }
    if (file !== entry.path || first < 1 || second < 0)
      throw new Error("Incomplete Git diff statistics");
    if (added === "-" || removed === "-") entry.binary = true;
    else {
      entry.additions = Number(added);
      entry.deletions = Number(removed);
    }
  }
  if (i !== fields.length - 1 || fields[i] !== "") throw new Error("Unexpected Git change data");
  return changes;
}

async function changeStats(dir: string, args: string[]) {
  return parseChanges(
    await runGitOrThrow([...args, ...DIFF_OPTIONS, "--raw", "--numstat", "-z", "--"], dir)
  );
}

const SAFE_REF_PATTERN = /^[\p{L}\p{M}\p{N}._\-/~^{}@]+$/u;

export function validateGitRef(ref: string): void {
  if (!ref || ref.length > 256) {
    throw new Error("Invalid git ref: empty or too long");
  }
  if (ref.startsWith("-") || !SAFE_REF_PATTERN.test(ref)) {
    throw new Error(`Invalid git ref: contains disallowed characters: ${ref}`);
  }
  if (ref.includes("..")) throw new Error("Invalid git ref: expected one revision");
}

/**
 * Validate a file path to prevent path traversal attacks.
 * Rejects paths containing ".." components.
 */
export function validateFilePath(filePath: string): void {
  if (!filePath) {
    throw new Error("Invalid file path: empty");
  }
  if (filePath.length > 1024) {
    throw new Error("Invalid file path: too long");
  }
  if (path.isAbsolute(filePath)) {
    throw new Error(`Invalid file path: absolute paths not allowed: ${filePath}`);
  }
  if (
    filePath.includes("\0") ||
    filePath
      .split("/")
      .some((part) => !part || part === ".." || part === "." || part.toLowerCase() === ".git")
  ) {
    throw new Error("Invalid file path: path traversal not allowed");
  }
}

const WORKTREE_STATUS = [
  "status",
  "--porcelain=v1",
  "-z",
  "--ignored=matching",
  "--untracked-files=normal",
];

function parseStatus(output: string): GitStatusEntry[] {
  const entries: GitStatusEntry[] = [];
  const records = output.split("\0");
  for (let i = 0; i < records.length - 1; i++) {
    const record = records[i] ?? "";
    const indexStatus = record.slice(0, 1).trim();
    const workTreeStatus = record.slice(1, 2).trim();
    const isRenamed = indexStatus === "R" || workTreeStatus === "R";
    const paired = isRenamed || indexStatus === "C" || workTreeStatus === "C";
    entries.push({
      path: record.slice(3),
      indexStatus,
      workTreeStatus,
      isUntracked: indexStatus === "?" && workTreeStatus === "?",
      isRenamed,
      origPath: paired ? records[++i] : undefined,
    });
  }
  return entries;
}

export const GitUtils = {
  /**
   * Check if path is inside a git repo.
   */
  async isGitRepo(dirPath: string): Promise<boolean> {
    const result = await runGit(["rev-parse", "--is-inside-work-tree"], dirPath);
    return result.exitCode === 0 && result.stdout.trim() === "true";
  },

  async getRepoRoot(dirPath: string, signal?: AbortSignal): Promise<string> {
    return line(["rev-parse", "--show-toplevel"], dirPath, "Failed to get repo root", signal);
  },

  /**
   * Get current branch name.
   * Returns "HEAD" if in detached HEAD state.
   */
  async getCurrentBranch(dirPath: string, signal?: AbortSignal): Promise<string> {
    const branch = await runGit(["symbolic-ref", "-q", "HEAD"], dirPath, OUTPUT_LIMIT, signal);
    if (branch.exitCode === 1) return "HEAD";
    if (branch.exitCode !== 0) throw new Error("Failed to get current branch");
    return branch.stdout.trimEnd().replace(/^refs\/heads\//, "");
  },

  async getHead(dirPath: string, signal?: AbortSignal) {
    const head = await runGit(
      ["rev-parse", "--verify", "-q", "HEAD"],
      dirPath,
      OUTPUT_LIMIT,
      signal
    );
    if (head.exitCode === 1) return undefined;
    if (head.exitCode !== 0) throw new Error("Failed to read HEAD");
    return head.stdout.trimEnd();
  },

  async resolveCommit(dirPath: string, ref: string) {
    validateGitRef(ref);
    return line(
      ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`],
      dirPath,
      "Unknown commit"
    );
  },

  async listBranches(repoPath: string): Promise<string[]> {
    const output = await runGitOrThrow(
      ["branch", "--format=%(refname:short)"],
      repoPath,
      "Failed to list branches"
    );
    if (!output) return [];
    return output.split("\n").filter((b) => b.length > 0);
  },

  async getCommonDirectory(dirPath: string, signal?: AbortSignal) {
    return realpath(
      await line(
        ["rev-parse", "--path-format=absolute", "--git-common-dir"],
        dirPath,
        undefined,
        signal
      )
    );
  },

  async listWorktrees(repoPath: string, signal?: AbortSignal) {
    const output = await runGitOrThrow(
      ["worktree", "list", "--porcelain", "-z"],
      repoPath,
      "Failed to list worktrees",
      signal
    );
    const entries = new Map<string, { branch?: string; prunable: boolean }>();
    for (const record of output.split("\0\0")) {
      const fields = record.split("\0");
      const first = fields[0];
      if (!first?.startsWith("worktree ")) continue;
      entries.set(first.slice("worktree ".length), {
        branch: fields
          .find((field) => field.startsWith("branch refs/heads/"))
          ?.slice("branch refs/heads/".length),
        prunable: fields.some((field) => field === "prunable" || field.startsWith("prunable ")),
      });
    }
    return entries;
  },

  async localBranchHead(repoPath: string, branch: string) {
    if (!(await GitUtils.isBranchName(repoPath, branch))) return;
    const result = await runGit(
      ["rev-parse", "--verify", "-q", "--end-of-options", `refs/heads/${branch}`],
      repoPath
    );
    return result.exitCode === 0 ? result.stdout.trimEnd() : undefined;
  },

  async branchExists(repoPath: string, branch: string): Promise<boolean> {
    return Boolean(await GitUtils.localBranchHead(repoPath, branch));
  },

  /**
   * Check if a branch is checked out in any worktree.
   * Returns the worktree path if found.
   */
  async isBranchCheckedOut(
    repoPath: string,
    branch: string
  ): Promise<{ checkedOut: boolean; worktreePath?: string }> {
    for (const [worktreePath, record] of await GitUtils.listWorktrees(repoPath)) {
      if (record.branch === branch) return { checkedOut: true, worktreePath };
    }
    return { checkedOut: false };
  },

  /**
   * Check for uncommitted changes (staged, unstaged, or untracked).
   */
  async hasUncommittedChanges(repoPath: string): Promise<boolean> {
    const output = await runGitOrThrow(
      ["status", "--porcelain"],
      repoPath,
      "Failed to check uncommitted changes"
    );
    return output.length > 0;
  },

  // Git can remove ignored files from an otherwise clean checkout.
  async hasWorktreeFiles(repoPath: string): Promise<boolean> {
    return (await runGitOrThrow(WORKTREE_STATUS, repoPath)).length > 0;
  },

  async getWorktreeCounts(cwd: string, signal: AbortSignal) {
    const result = await runGit(
      ["-c", "core.fsmonitor=false", ...WORKTREE_STATUS],
      cwd,
      512 * 1024,
      signal
    );
    if (
      result.exitCode !== 0 ||
      result.stderr ||
      (result.bytes.length && result.bytes.at(-1) !== 0)
    ) {
      throw new Error("Incomplete worktree status");
    }
    const counts = { tracked: 0, untracked: 0, ignored: 0 };
    for (const entry of parseStatus(result.stdout)) {
      if (entry.isUntracked) counts.untracked++;
      else if (entry.indexStatus === "!" && entry.workTreeStatus === "!") counts.ignored++;
      else counts.tracked++;
    }
    return counts;
  },

  async isBranchName(repoPath: string, branch: string): Promise<boolean> {
    return Boolean(
      branch &&
        branch !== "HEAD" &&
        !branch.startsWith("-") &&
        !branch.includes("\0") &&
        (await runGit(["check-ref-format", `refs/heads/${branch}`], repoPath)).exitCode === 0
    );
  },

  /**
   * Create a git worktree.
   *
   * If createBranch is true, creates a new branch at startPoint (or HEAD).
   * If createBranch is false, checks out an existing branch.
   */
  async createWorktree(opts: {
    repoPath: string;
    worktreePath: string;
    branch: string;
    createBranch: boolean;
    startPoint?: string;
  }): Promise<void> {
    const { repoPath, worktreePath, branch, createBranch, startPoint } = opts;

    if (!(await GitUtils.isBranchName(repoPath, branch))) {
      throw new Error("Invalid worktree branch");
    }
    if (startPoint) validateGitRef(startPoint);
    if (createBranch) {
      const args = ["worktree", "add", "-b", branch, worktreePath, startPoint ?? "HEAD"];
      await runGitOrThrow(args, repoPath, "Failed to create worktree with new branch");
    } else {
      if (!(await GitUtils.localBranchHead(repoPath, branch)))
        throw new Error("Existing local branch required");
      const args = ["worktree", "add", worktreePath, branch];
      await runGitOrThrow(args, repoPath, "Failed to create worktree");
    }
  },

  async removeWorktree(repoPath: string, worktreePath: string, force = false): Promise<void> {
    const args = ["worktree", "remove"];
    if (force) {
      args.push("--force");
    }
    args.push(worktreePath);
    await runGitOrThrow(args, repoPath, "Failed to remove worktree");
  },

  /**
   * Stash changes in a worktree before removal.
   * Returns true if changes were stashed, false if working tree was clean.
   */
  async stashChanges(worktreePath: string, sessionId: string): Promise<boolean> {
    const hasChanges = await GitUtils.hasUncommittedChanges(worktreePath);
    if (!hasChanges) {
      return false;
    }

    await runGitOrThrow(
      ["stash", "push", "-m", `codepiper-session-${sessionId}`],
      worktreePath,
      "Failed to stash changes"
    );
    return true;
  },

  /**
   * Generate worktree path for a session.
   * Pattern: <repoParentDir>/<repoBasename>-worktrees/<sessionId>/
   */
  getWorktreePath(repoPath: string, sessionId: string): string {
    const parentDir = path.dirname(repoPath);
    const repoName = path.basename(repoPath);
    return path.join(parentDir, `${repoName}-worktrees`, sessionId);
  },

  /**
   * Get working tree status (staged, unstaged, untracked files).
   */
  async getStatus(dirPath: string): Promise<GitStatusEntry[]> {
    const output = await runGitOrThrow(
      ["status", "--porcelain=v1", "-z", "-uall"],
      dirPath,
      "Failed to get status"
    );
    return parseStatus(output);
  },

  async getLog(dirPath: string, opts?: { limit?: number; since?: string }): Promise<GitLogEntry[]> {
    const args = ["log", "--format=%H%x00%h%x00%an%x00%ae%x00%aI%x00%s"];
    if (opts?.limit) {
      args.push(`-n`, String(opts.limit));
    } else {
      args.push("-n", "50");
    }
    if (opts?.since) {
      args.push(`--since=${opts.since}`);
    }

    if (!(await GitUtils.getHead(dirPath))) return [];
    const output = await line(args, dirPath, "Failed to get log");
    if (!output) return [];

    return output.split("\n").map((line) => {
      const [hash = "", shortHash = "", author = "", email = "", date = "", ...messageParts] =
        line.split("\0");
      return {
        hash,
        shortHash,
        author,
        email,
        date,
        message: messageParts.join("\0"),
      };
    });
  },

  /**
   * Get unified diff for working tree changes or between commits.
   */
  async getDiff(
    dirPath: string,
    opts?: {
      staged?: boolean;
      commitA?: string;
      commitB?: string;
      path?: string;
    }
  ): Promise<string> {
    const args = ["diff", ...DIFF_OPTIONS];
    if (opts?.staged) args.push("--cached");
    else if (opts?.commitA) {
      args.push(await GitUtils.resolveCommit(dirPath, opts.commitA));
      if (opts.commitB) args.push(await GitUtils.resolveCommit(dirPath, opts.commitB));
    }
    if (opts?.path) validateFilePath(opts.path);
    return runGitOrThrow(
      [...args, "--", ...(opts?.path ? [opts.path] : [])],
      dirPath,
      "Failed to get diff"
    );
  },

  async getFileAtRef(
    dirPath: string,
    ref: string,
    filePath: string,
    maxBytes = TEXT_LIMIT
  ): Promise<string> {
    const data = await GitUtils.getFileAtRefRaw(dirPath, ref, filePath, maxBytes);
    try {
      if (data.includes(0)) throw new Error("Binary data");
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
    } catch {
      throw new GitFileError("Binary or non-UTF-8 file", 415);
    }
  },

  async getFileAtRefRaw(
    dirPath: string,
    ref: string,
    filePath: string,
    maxBytes = 50 * 1024 * 1024
  ): Promise<Uint8Array> {
    validateFilePath(filePath);
    if (ref === "WORKING_TREE") return workingFile(dirPath, filePath, maxBytes);
    const prefix = ref === "INDEX" ? ":0" : await GitUtils.resolveCommit(dirPath, ref);
    const spec = `${prefix}:${filePath}`;
    // Freeze the blob before checking its size, even if the index changes mid-read.
    const oid = await runGit(["rev-parse", "--verify", "--end-of-options", spec], dirPath);
    if (oid.exitCode !== 0) throw new GitFileError("File not present at this revision", 404);
    const hash = oid.stdout.trim();
    const size = await line(["cat-file", "-s", hash], dirPath);
    checkSize(Number(size), maxBytes);
    const data = await runGit(["cat-file", "blob", hash], dirPath, maxBytes + 1024);
    if (data.exitCode !== 0 || data.bytes.length !== Number(size))
      throw new GitFileError("Blob unavailable", 404);
    return data.bytes;
  },

  async getFileFromWorkingTree(dirPath: string, filePath: string): Promise<string> {
    return GitUtils.getFileAtRef(dirPath, "WORKING_TREE", filePath);
  },

  async stageFiles(dirPath: string, paths: string[]): Promise<void> {
    for (const file of paths) validateFilePath(file);
    await runGitOrThrow(["add", "--", ...paths], dirPath, "Failed to stage files");
  },

  async unstageFiles(dirPath: string, paths: string[]): Promise<void> {
    for (const file of paths) validateFilePath(file);
    await runGitOrThrow(["reset", "--", ...paths], dirPath, "Failed to unstage files");
  },

  async getComparison(dirPath: string, ref: string, base?: string) {
    const modifiedRef = await GitUtils.resolveCommit(dirPath, ref);
    const originalRef = base
      ? await line(
          ["merge-base", await GitUtils.resolveCommit(dirPath, base), modifiedRef],
          dirPath
        )
      : ((await line(["rev-list", "--parents", "-n1", modifiedRef], dirPath)).split(" ")[1] ??
        null);
    const files = await changeStats(
      dirPath,
      originalRef
        ? ["diff", originalRef, modifiedRef]
        : ["diff-tree", "--root", "--no-commit-id", "-r", modifiedRef]
    );
    return { files, originalRef, modifiedRef };
  },

  async getDiffStat(dirPath: string, ref: string): Promise<GitDiffStatEntry[]> {
    return (await GitUtils.getComparison(dirPath, ref)).files;
  },

  async getDiffStatBetweenRefs(
    dirPath: string,
    refA: string,
    refB: string
  ): Promise<GitDiffStatEntry[]> {
    return (await GitUtils.getComparison(dirPath, refB, refA)).files;
  },

  async hasIndexFile(dirPath: string, filePath: string): Promise<boolean> {
    validateFilePath(filePath);
    const records = await runGitOrThrow(["ls-files", "--cached", "-z", "--", filePath], dirPath);
    return records.split("\0").includes(filePath);
  },

  async getWorkingDiffStat(dirPath: string, ref: string): Promise<GitDiffStatEntry[]> {
    return changeStats(dirPath, ["diff", await GitUtils.resolveCommit(dirPath, ref)]);
  },

  async getCommitDiff(dirPath: string, commitHash: string, filePath?: string): Promise<string> {
    const sha = await GitUtils.resolveCommit(dirPath, commitHash);
    if (filePath) validateFilePath(filePath);
    return runGitOrThrow(
      [
        "show",
        "--root",
        "--first-parent",
        "--format=",
        "--patch",
        ...DIFF_OPTIONS,
        sha,
        "--",
        ...(filePath ? [filePath] : []),
      ],
      dirPath,
      "Failed to get commit diff"
    );
  },
};
