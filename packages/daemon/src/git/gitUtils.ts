import { constants } from "node:fs";
import {
  copyFile,
  lstat,
  open,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import * as path from "node:path";

export interface GitStatusEntry {
  path: string;
  indexStatus: string;
  workTreeStatus: string;
  isUntracked: boolean;
  isRenamed: boolean;
  origPath?: string;
  /** Blob IDs in the last commit and in the index, with "+x" for an executable file. */
  headHash?: string;
  indexHash?: string;
  /** Moves when the file on disk is written, or the submodule is on another commit. */
  stamp?: string;
  /** Null when nothing is on disk. Only for the paths that the caller asked for. */
  workTreeHash?: string | null;
}

export interface GitFile {
  bytes: Uint8Array;
  hash: string;
  link: boolean;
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

export class FilesChangedError extends Error {
  constructor(readonly changed: string[]) {
    super("Some files changed after you read them. Nothing was staged.");
  }
}

async function runGit(
  args: string[],
  cwd: string,
  maxBuffer = OUTPUT_LIMIT,
  signal?: AbortSignal,
  env?: Record<string, string>
) {
  signal?.throwIfAborted();
  const proc = Bun.spawn(["git", "--literal-pathspecs", "-C", cwd, ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: args[0] === "worktree" ? 120_000 : 30_000,
    maxBuffer,
    signal,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", ...env },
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
  signal?: AbortSignal,
  env?: Record<string, string>
): Promise<string> {
  const result = await runGit(args, cwd, OUTPUT_LIMIT, signal, env);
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
    const limit = max < 1024 * 1024 ? `${max / 1024} KiB` : `${max / 1024 / 1024} MiB`;
    throw new GitFileError(`This file is larger than the limit of ${limit}.`, 413);
  }
}

function diskHasher(link = false) {
  return new Bun.CryptoHasher("sha256").update(link ? "link\0" : "");
}

// A link stands for the path it points to, as in a Git blob. Nothing is opened through one.
async function openWorking(cwd: string, file: string) {
  let dir = await realpath(cwd);
  // Look for links one by one: on macOS, realpath can answer in another letter case or Unicode form.
  for (const part of path.dirname(file).split("/")) {
    dir = path.join(dir, part);
    if (!(await lstat(dir).catch(() => null))?.isDirectory()) return null;
  }
  const absolute = path.join(dir, path.basename(file));
  const info = await lstat(absolute).catch(() => null);
  if (!info) return null;
  if (info.isSymbolicLink()) return { target: await readlink(absolute, { encoding: "buffer" }) };
  if (info.isDirectory()) {
    const head = await submoduleHead(absolute);
    return head ? { head } : null;
  }
  if (!info.isFile()) return {};
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  return { handle: await open(absolute, flags).catch(() => undefined) };
}

function versionHash(hash: string, executable: boolean) {
  return executable ? `${hash}+x` : hash;
}

/** Whether Git reads the executable bit from disk. If not, a file keeps the one in the index. */
async function readsFileMode(cwd: string) {
  const { stdout } = await runGit(["config", "--type=bool", "core.fileMode"], cwd);
  return stdout !== "false\n";
}

async function isExecutable(cwd: string, file: string, mode: number, readsMode: boolean) {
  if (readsMode) return (mode & constants.S_IXUSR) !== 0;
  const entry = await runGitOrThrow(["ls-files", "--stage", "-z", "--", file], cwd);
  return entry.startsWith("100755");
}

// A submodule stands for the commit that it is on, in the words of a Git patch.
function submodule(hash: string): GitFile {
  return { bytes: Buffer.from(`Subproject commit ${hash}\n`), hash, link: false };
}

// Git also finds a repository in a parent folder. The prefix is empty when it is this folder.
async function submoduleHead(dir: string) {
  const args = ["rev-parse", "--show-prefix", "--verify", "-q", "HEAD"];
  const { stdout, exitCode } = await runGit(args, dir);
  const [prefix, head] = stdout.split("\n");
  return exitCode === 0 && !prefix ? head : undefined;
}

async function isPlainFolder(location: string) {
  const info = await lstat(location).catch(() => null);
  return info?.isDirectory() && !(await submoduleHead(location));
}

async function workingHash(cwd: string, file: string, readsMode: boolean): Promise<string | null> {
  const found = await openWorking(cwd, file);
  if (!found) return null;
  if (found.target) return diskHasher(true).update(found.target).digest("hex");
  if (found.head) return found.head;
  if (!found.handle) return "unreadable";
  try {
    const hasher = diskHasher();
    for await (const chunk of found.handle.createReadStream({ autoClose: false }))
      hasher.update(chunk);
    const { mode } = await found.handle.stat();
    return versionHash(hasher.digest("hex"), await isExecutable(cwd, file, mode, readsMode));
  } finally {
    await found.handle.close();
  }
}

async function workingFile(cwd: string, file: string, max: number): Promise<GitFile> {
  const missing = new GitFileError("This file is not on disk, or Git ignores it.", 404);
  const { listed, readsMode } = await Promise.allKeyed({
    listed: runGitOrThrow(
      ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", file],
      cwd
    ),
    readsMode: readsFileMode(cwd),
  });
  if (!listed.split("\0").some((name) => name === file || name === `${file}/`)) throw missing;
  const found = await openWorking(cwd, file);
  if (found?.target) {
    const hash = diskHasher(true).update(found.target).digest("hex");
    return { bytes: found.target, hash, link: true };
  }
  if (found?.head) return submodule(found.head);
  const handle = found?.handle;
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
    if (used !== info.size) throw new GitFileError("This file changed while reading.", 404);
    const read = bytes.subarray(0, used);
    const executable = await isExecutable(cwd, file, info.mode, readsMode);
    const hash = versionHash(diskHasher().update(read).digest("hex"), executable);
    return { bytes: read, hash, link: false };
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
  "--porcelain=v2",
  "-z",
  "--ignored=matching",
  "--untracked-files=normal",
];

// "1 XY sub mH mI mW hH hI path", "2 … hI score path NUL origPath",
// "u XY sub m1 m2 m3 mW h1 h2 h3 path", "? path" and "! path". A "#" record is not about a file:
// status.showStash adds "# stash N".
function parseStatus(output: string): GitStatusEntry[] {
  const entries: GitStatusEntry[] = [];
  const records = output.split("\0");
  for (let i = 0; i < records.length - 1; i++) {
    const record = records[i] ?? "";
    const kind = record.slice(0, 1);
    if (kind === "#") continue;
    if (kind === "?" || kind === "!") {
      entries.push({
        // Git ends the name of an untracked repository in "/", and drops it once it is staged.
        path: record.slice(2).replace(/\/$/, ""),
        indexStatus: kind,
        workTreeStatus: kind,
        isUntracked: kind === "?",
        isRenamed: false,
      });
      continue;
    }
    const fields = record.split(" ");
    const codes = fields[1]?.replaceAll(".", " ") ?? "";
    const conflict = kind === "u";
    const blob = (hash?: string, mode?: string) =>
      hash && /[^0]/.test(hash) ? versionHash(hash, mode === "100755") : undefined;
    entries.push({
      path: fields.slice(conflict ? 10 : kind === "2" ? 9 : 8).join(" "),
      indexStatus: codes.slice(0, 1).trim(),
      workTreeStatus: codes.slice(1).trim(),
      isUntracked: false,
      isRenamed: codes.includes("R"),
      origPath: kind === "2" ? records[++i] : undefined,
      headHash: conflict ? blob(fields[8], fields[4]) : blob(fields[6], fields[3]),
      indexHash: conflict ? undefined : blob(fields[7], fields[4]),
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

  /** Names relative to the session, even when it started below the repository root. */
  async listWorkingFiles(cwd: string, directory: string, signal: AbortSignal) {
    if (!Bun.which("git")) return null;
    const listed = await runGit(
      [
        "-c",
        "core.fsmonitor=false",
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "-z",
        "--",
        directory || ".",
      ],
      cwd,
      OUTPUT_LIMIT,
      signal,
      { LC_ALL: "C" }
    );
    if (listed.exitCode === 0) return listed.stdout.split("\0");
    // A Git read failure must not silently expose files excluded by that repository.
    if (listed.stderr.startsWith("fatal: not a git repository")) return null;
    throw new Error("Could not list working files");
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
  /** Whether removing this worktree could lose something, also in files that Git was told to skip. */
  async hasWorktreeFiles(repoPath: string): Promise<boolean> {
    if (parseStatus(await runGitOrThrow(WORKTREE_STATUS, repoPath)).length) return true;
    const listed = await runGit(["ls-files", "-v", "-z"], repoPath, 64 * 1024 * 1024);
    if (listed.exitCode !== 0) throw new Error("Failed to list files");
    // "S" is skip-worktree and a lower-case letter assume-unchanged. A sparse checkout skips
    // files that are not on disk.
    const skipped = listed.stdout.split("\0").filter((entry) => /^[a-zS] /.test(entry));
    const found = await Promise.all(
      skipped.map((entry) =>
        lstat(path.join(repoPath, entry.slice(2))).catch((error) => {
          if (error.code !== "ENOENT") throw error;
        })
      )
    );
    return found.some(Boolean);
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
   * Generate worktree path for a session.
   * Pattern: <repoParentDir>/<repoBasename>-worktrees/<sessionId>/
   */
  getWorktreePath(repoPath: string, sessionId: string): string {
    const parentDir = path.dirname(repoPath);
    const repoName = path.basename(repoPath);
    return path.join(parentDir, `${repoName}-worktrees`, sessionId);
  },

  /** Staged, unstaged and untracked files. `dirPath` is the top of the checkout. */
  async getStatus(dirPath: string, hashed: string[] = []): Promise<GitStatusEntry[]> {
    const output = await runGitOrThrow(
      ["status", "--porcelain=v2", "-z", "-uall"],
      dirPath,
      "Failed to get status"
    );
    const entries = parseStatus(output);
    await Promise.all(
      entries.map(async (entry) => {
        const location = path.join(dirPath, entry.path);
        const info = await lstat(location, { bigint: true }).catch(() => undefined);
        // A commit in a submodule does not touch the folder that holds it.
        if (info?.isDirectory()) entry.stamp = await submoduleHead(location);
        else if (info) entry.stamp = `${info.ctimeNs}.${info.size}.${info.ino}`;
      })
    );
    if (!hashed.length) return entries;
    const wanted = new Set(hashed);
    const readsMode = await readsFileMode(dirPath);
    for (const entry of entries)
      if (wanted.has(entry.path))
        entry.workTreeHash = await workingHash(dirPath, entry.path, readsMode);
    return entries;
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
  ): Promise<{ content: string; hash: string; link: boolean }> {
    const { bytes, hash, link } = await GitUtils.getFileAtRefRaw(dirPath, ref, filePath, maxBytes);
    try {
      if (bytes.includes(0)) throw new Error("Binary data");
      const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      return { content, hash, link };
    } catch {
      throw new GitFileError("No preview for binary files.", 415);
    }
  },

  async getFileAtRefRaw(
    dirPath: string,
    ref: string,
    filePath: string,
    maxBytes = 50 * 1024 * 1024
  ): Promise<GitFile> {
    validateFilePath(filePath);
    if (ref === "WORKING_TREE") return workingFile(dirPath, filePath, maxBytes);
    const list =
      ref === "INDEX"
        ? ["ls-files", "--stage"]
        : ["ls-tree", "--full-tree", await GitUtils.resolveCommit(dirPath, ref)];
    // "mode hash stage" from the index and "mode type hash" from a commit
    const output = await runGitOrThrow([...list, "-z", "--", filePath], dirPath);
    const [entry = ""] = output.split("\0");
    const tab = entry.indexOf("\t");
    const [mode, second = "", third = ""] = entry.slice(0, tab).split(" ");
    if (entry.slice(tab + 1) !== filePath)
      throw new GitFileError("This file is not in this version.", 404);
    if (ref === "INDEX" && third !== "0")
      throw new GitFileError("This file has a merge conflict.", 415);
    // Freeze the blob before checking its size, even if the index changes mid-read.
    const hash = ref === "INDEX" ? second : third;
    if (mode === "160000") return submodule(hash);
    const size = await line(["cat-file", "-s", hash], dirPath);
    checkSize(Number(size), maxBytes);
    const data = await runGit(["cat-file", "blob", hash], dirPath, maxBytes + 1024);
    if (data.exitCode !== 0 || data.bytes.length !== Number(size))
      throw new GitFileError("Blob unavailable", 404);
    return {
      bytes: data.bytes,
      hash: versionHash(hash, mode === "100755"),
      link: mode === "120000",
    };
  },

  /** `expected` has the hash of each file that a person read. If one moved, nothing is staged. */
  async stageFiles(
    dirPath: string,
    paths: string[],
    expected: Record<string, string | null> = {}
  ): Promise<void> {
    for (const file of paths) validateFilePath(file);
    const read = new Map(Object.entries(expected));
    const index = await line(
      ["rev-parse", "--path-format=absolute", "--git-path", "index"],
      dirPath
    );
    // Work on a copy that is also Git's own lock, so neither Git nor a person sees unread text staged.
    const lock = `${index}.lock`;
    await writeFile(lock, "", { flag: "wx" }).catch((error) => {
      if (error.code === "EEXIST") throw new Error("Another Git command is running. Try again.");
      throw error;
    });
    try {
      const saved = await stat(index).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (saved) {
        await copyFile(index, lock);
        // Git reads a file again when it is not older than the index. A copy with a new time
        // would hide an edit that was made in the second of the last staging.
        const second = Math.floor(saved.mtimeMs / 1000);
        await utimes(lock, second, second);
      } else await rm(lock);
      const git = (args: string[], files: string[]) =>
        runGitOrThrow([...args, "--", ...files], dirPath, "Failed to stage files", undefined, {
          GIT_INDEX_FILE: lock,
        });
      // `git add` stages every file in a folder, also when the folder took the name of a deleted
      // file. `update-index --remove` then stages the deletion, and refuses any other folder.
      const deleted: string[] = [];
      const folders: string[] = [];
      const present: string[] = [];
      for (const file of paths) {
        if (read.get(file) === null) deleted.push(file);
        else if (await isPlainFolder(path.join(dirPath, file))) folders.push(file);
        else present.push(file);
      }
      if (deleted.length) await git(["update-index", "--force-remove"], deleted);
      if (folders.length) await git(["update-index", "--remove"], folders);
      if (present.length) await git(["add"], present);
      const changed: string[] = [];
      const readsMode = await readsFileMode(dirPath);
      for (const [file, hash] of read)
        if ((await workingHash(dirPath, file, readsMode)) !== hash) changed.push(file);
      if (changed.length) throw new FilesChangedError(changed);
      await rename(lock, index);
    } catch (error) {
      await rm(lock, { force: true });
      throw error;
    }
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
