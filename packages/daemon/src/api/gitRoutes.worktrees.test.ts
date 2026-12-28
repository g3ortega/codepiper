import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import type { SessionHandle } from "@codepiper/core";
import { Database } from "../db/db";
import { GitUtils } from "../git/gitUtils";
import { verifySessionWorktree } from "../git/worktreeIdentity";
import {
  handleGitFile,
  handleGitStage,
  handleGitStatus,
  handleGitUnstage,
  handleRetainedWorktrees,
} from "./gitRoutes";
import type { RouteContext } from "./routes";

function git(cwd: string, ...args: string[]) {
  const result = Bun.spawnSync(["git", "-C", cwd, ...args]);
  if (!result.success) throw new Error(result.stderr.toString());
  return result.stdout.toString().trimEnd();
}

function post(body: unknown) {
  return new Request("http://localhost/git/retained-worktrees", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

describe("retained and session worktrees", () => {
  let root: string;
  let repo: string;
  let cwd: string;
  let db: Database;
  let ctx: RouteContext;
  let session: SessionHandle;
  const req = new Request("http://localhost/git/status");
  const scan = (source = repo) => handleRetainedWorktrees(post({ cwd: source }), ctx);

  beforeEach(async () => {
    root = realpathSync(mkdtempSync("/tmp/codepiper-worktrees-"));
    repo = join(root, "my project");
    mkdirSync(repo);
    git(repo, "init", "-b", "main");
    git(repo, "config", "user.name", "Fixture");
    git(repo, "config", "user.email", "fixture@example.org");
    writeFileSync(join(repo, "tracked.txt"), "original\n");
    writeFileSync(join(repo, ".gitignore"), ".cache/\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "initial");

    const id = crypto.randomUUID();
    cwd = GitUtils.getWorktreePath(repo, id);
    git(repo, "worktree", "add", "-b", "topic", cwd);
    db = new Database(":memory:");
    await db.init();
    db.createSession({
      id,
      provider: "codex",
      cwd,
      status: "STOPPED",
      metadata: { worktree: { repoRoot: repo, worktreePath: cwd, branch: "topic" } },
    });
    const row = db.getSession(id);
    if (!row) throw new Error("Missing fixture");
    session = row;
    ctx = { db, sessionManager: { getSession: () => undefined } } as unknown as RouteContext;
  }, 15000);

  afterEach(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("accepts branch changes, detached HEAD and ordinary nested directories", async () => {
    const { id } = session;
    const nested = join(repo, "src");
    mkdirSync(nested);
    db.createSession({ id: "plain", cwd: nested, provider: "codex", status: "RUNNING" });
    expect((await handleGitStatus(req, ctx, "plain")).status).toBe(200);

    git(cwd, "switch", "-c", "renamed-topic");
    git(cwd, "tag", "renamed-topic");
    writeFileSync(join(cwd, "tracked.txt"), "local edit\n");
    expect(await (await handleGitStatus(req, ctx, id)).json()).toMatchObject({
      branch: "renamed-topic",
    });
    expect((await handleGitStage(post({ paths: ["tracked.txt"] }), ctx, id)).status).toBe(200);
    expect(git(cwd, "diff", "--cached", "--name-only")).toBe("tracked.txt");
    expect((await handleGitUnstage(post({ paths: ["tracked.txt"] }), ctx, id)).status).toBe(200);
    expect(git(cwd, "diff", "--cached", "--name-only")).toBe("");
    git(cwd, "switch", "--detach");
    expect(await (await handleGitStatus(req, ctx, id)).json()).toMatchObject({ branch: "HEAD" });
    expect((await (await scan()).json()).worktrees[0]).toMatchObject({
      branch: "HEAD",
      state: "verified",
    });

    if (process.platform === "darwin") {
      const alias = (path: string) => path.replace(/^\/private\/tmp\//, "/tmp/");
      await verifySessionWorktree({
        ...session,
        cwd: alias(cwd),
        metadata: { worktree: { repoRoot: alias(repo), worktreePath: alias(cwd) } },
      });
      expect((await (await scan(alias(nested))).json()).repoRoot).toBe(repo);
    }
  }, 15000);

  test("a different repository at the saved path cannot be reviewed, staged or unstaged", async () => {
    const other = join(root, "other");
    renameSync(cwd, join(root, "moved"));
    git(root, "clone", "--quiet", "--local", "--no-hardlinks", repo, other);
    git(other, "worktree", "add", "-b", "topic", cwd);
    writeFileSync(join(cwd, "tracked.txt"), "saved replacement\n");
    git(cwd, "add", "tracked.txt");
    writeFileSync(join(cwd, "tracked.txt"), "new replacement\n");
    const file = new Request("http://localhost/git/file?ref=WORKING_TREE&path=tracked.txt");
    await expect(verifySessionWorktree(session)).rejects.toThrow("verify");
    for (const result of [
      await handleGitStatus(req, ctx, session.id),
      await handleGitFile(file, ctx, session.id),
      await handleGitStage(post({ paths: ["tracked.txt"] }), ctx, session.id),
      await handleGitUnstage(post({ paths: ["tracked.txt"] }), ctx, session.id),
    ]) {
      expect(result.status).toBe(409);
      expect(await result.text()).not.toContain("replacement");
      expect(git(cwd, "show", ":tracked.txt")).toBe("saved replacement");
    }
    expect((await (await scan()).json()).worktrees).toEqual([{ cwd, state: "unverified" }]);
  }, 15000);

  test("missing and redirected directories keep their own states without following links", async () => {
    const moved = join(root, "moved");
    renameSync(cwd, moved);
    expect((await (await scan()).json()).worktrees).toEqual([{ cwd, state: "missing" }]);
    await expect(verifySessionWorktree(session)).rejects.toThrow("missing");
    symlinkSync(moved, cwd);
    expect((await (await scan()).json()).worktrees).toEqual([{ cwd, state: "unverified" }]);
    expect((await handleGitStatus(req, ctx, session.id)).status).toBe(409);
    await expect(verifySessionWorktree({ ...session, metadata: { parallel: {} } })).rejects.toThrow(
      "verify"
    );
  }, 15000);

  test("expiry still allows a read-only summary from Git without session history or filenames", async () => {
    db.db.run("UPDATE sessions SET updated_at = 1");
    expect(db.cleanupOldSessions(1000)).toHaveLength(1);
    git(cwd, "switch", "-c", "user-chosen-name");
    git(cwd, "mv", "tracked.txt", "sensitive name.txt");
    mkdirSync(join(cwd, ".cache"));
    writeFileSync(join(cwd, ".cache", "private.txt"), "hidden");
    mkdirSync(join(cwd, "drafts"));
    writeFileSync(join(cwd, "drafts", "one.txt"), "private text");
    writeFileSync(join(cwd, "drafts", "two.txt"), "more private text");
    const index = resolve(cwd, git(cwd, "rev-parse", "--git-path", "index"));
    const before = readFileSync(index);
    // A matching branch outside the managed layout and an unregistered UUID directory are excluded.
    git(repo, "worktree", "add", "-b", "codepiper/demo/1-codex", join(root, "unrelated"));
    mkdirSync(GitUtils.getWorktreePath(repo, crypto.randomUUID()));
    const response = await scan();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({
      repoRoot: repo,
      truncated: false,
      worktrees: [
        {
          cwd,
          state: "verified",
          head: git(cwd, "rev-parse", "HEAD"),
          branch: "user-chosen-name",
          counts: { tracked: 1, untracked: 1, ignored: 1 },
        },
      ],
    });
    expect(readFileSync(index)).toEqual(before);
    expect(db.listSessions()).toEqual([]);
    expect(db.parallelHistory.list()).toEqual([]);
    expect((await handleGitStatus(req, ctx, session.id)).status).toBe(404);
  }, 15000);

  test("invalid requests and unavailable repositories never echo the supplied value", async () => {
    for (const body of [
      null,
      [],
      {},
      { cwd: 7 },
      { cwd: "private" },
      { cwd: "/private/../other" },
      { cwd: "/private\0" },
      { cwd: "/private\n" },
      { cwd: `/private${"a".repeat(4096)}` },
      { cwd: repo, remove: true },
    ]) {
      const result = await handleRetainedWorktrees(post(body), ctx);
      expect(result.status).toBe(400);
      expect(await result.text()).not.toContain("private");
    }
    const unreadable = await scan(join(root, "private"));
    expect(unreadable.status).toBe(422);
    expect(await unreadable.text()).not.toContain("private");
    expect((await scan(root)).status).toBe(422);
  });

  test("a status failure is not reported as zero changes, and unverifiable HEAD is unknown", async () => {
    const count = spyOn(GitUtils, "getWorktreeCounts").mockRejectedValue(new Error("private path"));
    try {
      const data = await (await scan()).json();
      expect(data.worktrees[0]).toEqual({
        cwd,
        state: "verified",
        branch: "topic",
        head: git(cwd, "rev-parse", "HEAD"),
      });
    } finally {
      count.mockRestore();
    }
    const head = spyOn(GitUtils, "getHead").mockRejectedValue(new Error("private path"));
    try {
      expect((await (await scan()).json()).worktrees).toEqual([{ cwd, state: "unknown" }]);
    } finally {
      head.mockRestore();
    }
  }, 15000);

  test("inspection caps eligible entries and skips malformed paths", async () => {
    const paths = Array.from({ length: 34 }, () =>
      GitUtils.getWorktreePath(repo, crypto.randomUUID())
    );
    const entries = new Map(
      [GitUtils.getWorktreePath(repo, "-".repeat(36)), ...paths].map((path) => [
        path,
        { prunable: true },
      ])
    );
    const list = spyOn(GitUtils, "listWorktrees").mockResolvedValue(entries);
    try {
      const data = await (await scan()).json();
      expect(data.truncated).toBe(true);
      expect(data.worktrees).toEqual(paths.slice(0, 32).map((cwd) => ({ cwd, state: "missing" })));
    } finally {
      list.mockRestore();
    }
  });
});
