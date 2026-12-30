import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { SessionHandle } from "../../../core";
import { GitUtils } from "./gitUtils";
import { inspectRetainedWorktrees } from "./retainedWorktrees";
import { prepareResumeCheckout, verifySessionWorktree } from "./worktreeIdentity";

let dir: string;
let repoRoot: string;
let cwd: string;
let session: SessionHandle;

function git(at: string, ...args: string[]) {
  const author = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
  const result = Bun.spawnSync(["git", "-C", at, ...author, ...args]);
  if (result.exitCode) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

beforeEach(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "worktree-identity-")));
  repoRoot = path.join(dir, "repo");
  fs.mkdirSync(repoRoot);
  git(repoRoot, "init", "-qb", "main");
  fs.writeFileSync(path.join(repoRoot, "notes.txt"), "saved\n");
  git(repoRoot, "add", ".");
  git(repoRoot, "commit", "-qm", "first");
  git(repoRoot, "branch", "work");
  const id = crypto.randomUUID();
  cwd = GitUtils.getWorktreePath(repoRoot, id);
  fs.mkdirSync(path.dirname(cwd));
  session = {
    id,
    cwd,
    metadata: {
      worktree: { repoRoot, worktreePath: cwd, branch: "work" },
      releasedWorktree: {
        branch: "work",
        head: git(repoRoot, "rev-parse", "work"),
        common: await GitUtils.getCommonDirectory(repoRoot),
      },
    },
  } as unknown as SessionHandle;
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("restoring a released checkout", () => {
  test("a commit in a checkout that was already restored does not stop the next resume", async () => {
    await prepareResumeCheckout(session);
    git(cwd, "commit", "--allow-empty", "-qm", "made after the restore");
    await prepareResumeCheckout(session);

    git(cwd, "switch", "-qc", "elsewhere");
    await expect(prepareResumeCheckout(session)).rejects.toThrow("Could not verify");
  });

  test("a branch that moved while the checkout was gone still stops it", async () => {
    git(repoRoot, "switch", "-q", "work");
    git(repoRoot, "commit", "--allow-empty", "-qm", "moved");
    git(repoRoot, "switch", "-q", "main");
    await expect(prepareResumeCheckout(session)).rejects.toThrow("Branch work moved");
    expect(fs.existsSync(cwd)).toBe(false);
  });
});

test("a checkout is found in a folder whose accents are stored as separate characters", async () => {
  const folder = path.join(dir, "cafe\u0301");
  fs.mkdirSync(folder);
  const moved = path.join(folder, "repo");
  fs.renameSync(repoRoot, moved);
  const checkout = GitUtils.getWorktreePath(moved, session.id);
  const worktree = { repoRoot: moved, worktreePath: checkout, branch: "work" };
  await GitUtils.createWorktree({ ...worktree, repoPath: moved, createBranch: false });
  const running = { ...session, cwd: checkout, metadata: { worktree } };
  const verified = await verifySessionWorktree(running);
  expect(verified?.branch).toBe("work");
  expect((await inspectRetainedWorktrees(moved)).worktrees).toMatchObject([{ state: "verified" }]);

  const head = git(checkout, "rev-parse", "HEAD");
  await GitUtils.removeWorktree(moved, checkout);
  const releasedWorktree = { ...verified, head };
  await prepareResumeCheckout({ ...running, metadata: { worktree, releasedWorktree } });
  expect(fs.existsSync(path.join(checkout, "notes.txt"))).toBe(true);
}, 15000);

test("edits that Git was told to skip keep a worktree, and a sparse checkout does not", async () => {
  await prepareResumeCheckout(session);
  expect(await GitUtils.hasWorktreeFiles(cwd)).toBe(false);
  for (const flag of ["skip-worktree", "assume-unchanged"]) {
    git(cwd, "update-index", `--${flag}`, "notes.txt");
    fs.writeFileSync(path.join(cwd, "notes.txt"), "a local edit\n");
    expect(git(cwd, "status", "--porcelain")).toBe("");
    expect(await GitUtils.hasWorktreeFiles(cwd)).toBe(true);
    git(cwd, "update-index", `--no-${flag}`, "notes.txt");
    git(cwd, "checkout", "-q", "notes.txt");
  }
  git(cwd, "sparse-checkout", "set", "--no-cone", "nothing");
  expect(fs.existsSync(path.join(cwd, "notes.txt"))).toBe(false);
  expect(await GitUtils.hasWorktreeFiles(cwd)).toBe(false);
});
