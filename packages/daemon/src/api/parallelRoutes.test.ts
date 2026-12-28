import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ParallelComparison, ParallelLaunch } from "@codepiper/core/src/parallel";
import { Database } from "../db/db";
import { GitUtils } from "../git/gitUtils";
import type { CreateSessionOptions } from "../sessions/sessionManager";
import {
  handleArchive,
  handleCompare,
  handleLaunch,
  handleList,
  handlePatch,
} from "./parallelRoutes";

function git(cwd: string, ...args: string[]) {
  const result = Bun.spawnSync(["git", "-C", cwd, ...args]);
  if (!result.success) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

describe("parallel worktree routes", () => {
  let root: string;
  let repo: string;
  let db: Database;
  let ctx: Parameters<typeof handleLaunch>[1];
  let originalPath: string | undefined;
  const get = (params?: Record<string, string>) =>
    new Request(`http://localhost/parallel?${new URLSearchParams(params)}`);
  const launch = (options: unknown) =>
    handleLaunch(
      new Request("http://localhost/parallel", { method: "POST", body: JSON.stringify(options) }),
      ctx
    );

  beforeEach(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "codepiper-parallel-")));
    repo = join(root, "sample repo");
    mkdirSync(repo);
    git(repo, "init", "-b", "main");
    git(repo, "config", "user.name", "Test");
    git(repo, "config", "user.email", "test@example.org");
    writeFileSync(join(repo, "main.ts"), "shared\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "initial");
    db = new Database(":memory:");
    await db.init();
    originalPath = process.env.PATH;
    for (const name of ["codex", "opencode", "claude", "tmux"]) {
      const path = join(root, name);
      writeFileSync(path, "#!/bin/sh\nexit 1\n");
      chmodSync(path, 0o700);
    }
    process.env.PATH = `${root}:${originalPath}`;
    ctx = {
      db,
      sessionManager: {
        canStart: () => true,
        getSession: () => undefined,
        async createSession(opts: CreateSessionOptions) {
          const w = opts.worktree;
          const id = opts.sessionIdOverride;
          if (!(w?.keep && opts.parallel && id)) throw new Error("Missing checkout");
          const cwd = GitUtils.getWorktreePath(opts.cwd, id);
          await GitUtils.createWorktree({ ...w, worktreePath: cwd, repoPath: opts.cwd });
          db.createSession({
            id,
            cwd,
            provider: opts.provider,
            status: "RUNNING",
            metadata: {
              parallel: opts.parallel,
              worktree: { ...w, repoRoot: opts.cwd },
              launch: { args: ["private fixture"] },
            },
          });
          return db.getSession(id);
        },
      } as unknown as typeof ctx.sessionManager,
    };
  });

  afterEach(() => {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    db.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("rejects malformed, over-capacity and non-Git launches before creating anything", async () => {
    const good = { cwd: repo, providers: ["codex", "codex"] };
    for (const bad of [
      null,
      {},
      { ...good, cwd: "relative" },
      { ...good, providers: ["missing", "codex"] },
      { ...good, providers: ["codex"] },
      { ...good, providers: Array(5).fill("codex") },
      { ...good, base: "--help" },
      { ...good, dangerousMode: true },
      { ...good, label: "line\nbreak" },
    ]) {
      expect((await launch(bad)).status).toBe(400);
    }
    expect((await launch({ ...good, cwd: root })).status).toBe(422);
    expect((await launch({ ...good, base: "no-such-branch" })).status).toBe(422);
    ctx.sessionManager.canStart = () => false;
    expect((await launch(good)).status).toBe(409);
    expect(db.listSessions()).toHaveLength(0);
    expect(existsSync(`${repo}-worktrees`)).toBe(false);
    expect((await handleCompare(get(), ctx, "missing")).status).toBe(404);
  }, 15000);

  test("reports partial starts and preserves the successful checkout", async () => {
    const create = ctx.sessionManager.createSession;
    ctx.sessionManager.createSession = async (options) => {
      if (options.parallel?.index === 1) throw new Error("internal diagnostic");
      return create(options);
    };
    const response = await launch({ cwd: repo, providers: ["codex", "codex"] });
    if (response.status >= 400) throw new Error(await response.text());
    expect(response.status).toBe(207);
    const result = (await response.json()) as ParallelLaunch;
    expect(result.group.members).toHaveLength(1);
    expect(result.failures[0]?.index).toBe(1);
    expect(JSON.stringify(result)).not.toContain("internal diagnostic");
    const [member] = result.group.members;
    if (!member) throw new Error("No member");
    expect(existsSync(member.cwd)).toBe(true);
    rmSync(member.cwd, { recursive: true, force: true });
    const unavailable = (await (
      await handleCompare(get(), ctx, result.group.id)
    ).json()) as ParallelComparison;
    expect(unavailable.members[0]?.error).toContain("worktree");
  }, 15000);

  test("compares committed, staged and unstaged edits, verifies an applicable patch and exports names only", async () => {
    const original = git(repo, "rev-parse", "HEAD");
    writeFileSync(join(repo, "main.ts"), "source edits\n");
    const response = await launch({
      cwd: repo,
      providers: ["codex", "opencode", "claude-code"],
      label: "private title",
    });
    if (response.status >= 400) throw new Error(await response.text());
    expect(response.status).toBe(201);
    const { group, dirtySource } = (await response.json()) as ParallelLaunch;
    expect(dirtySource).toBe(true);
    const { id } = group;
    const [a, b, c] = group.members;
    if (!(a && b && c)) throw new Error("Missing checkouts");
    expect(new Set(group.members.map((member) => member.cwd)).size).toBe(3);
    expect(group.baseCommit).toBe(original);
    for (const member of group.members) {
      expect(git(member.cwd, "rev-parse", "HEAD")).toBe(original);
      expect(await Bun.file(join(member.cwd, "main.ts")).text()).toBe("shared\n");
    }
    writeFileSync(join(a.cwd, "main.ts"), "first implementation\n");
    git(a.cwd, "commit", "-am", "candidate A");
    writeFileSync(join(b.cwd, "main.ts"), "second implementation\n");
    writeFileSync(join(b.cwd, "extra"), "added\n");
    git(b.cwd, "add", "extra");
    writeFileSync(join(c.cwd, "note"), "hidden note text");
    writeFileSync(join(c.cwd, "icon"), Uint8Array.of(0, 9, 3));
    git(c.cwd, "add", "icon");
    git(c.cwd, "rm", "main.ts");
    const list = await (await handleList(get(), ctx)).json();
    expect(list.groups).toHaveLength(1);
    expect(list.groups[0].id).toBe(id);
    expect(JSON.stringify(list)).not.toContain("private fixture");

    const result = (await (await handleCompare(get(), ctx, id)).json()) as ParallelComparison;
    expect(result.overlaps).toEqual([{ path: "main.ts", indexes: [0, 1, 2] }]);
    expect(result.members[0]?.head).not.toBe(original);
    expect(result.members[1]?.files).toHaveLength(2);
    expect(result.members[2]?.untracked).toEqual(["note"]);
    expect(result.members[2]?.files.find((file) => file.path === "icon")?.binary).toBe(true);
    const patch = async (left: string, right: string, path: string) =>
      handlePatch(get({ left, right, path }), ctx, id);
    const diff = await (await patch(a.id, b.id, "main.ts")).json();
    expect(Bun.diff.applyPatch("first implementation\n", diff.patch)).toBe(
      "second implementation\n"
    );
    const deletion = await (await patch("base", c.id, "main.ts")).json();
    expect(deletion.rightExists).toBe(false);
    expect(deletion.patch).toContain("-shared");
    expect((await patch("base", c.id, "note")).status).toBe(404);
    expect((await patch("base", c.id, "icon")).status).toBe(415);
    expect((await patch("base", c.id, "../main.ts")).status).toBe(400);
    expect((await patch("base", "not-a-member", "main.ts")).status).toBe(404);
    const archive = await handleArchive(get(), ctx, id);
    expect(archive.headers.get("Content-Type")).toBe("application/zip");
    const entries = await new Bun.Archive(await archive.bytes()).files();
    expect([...entries.keys()].sort()).toEqual(["review.json", "summary.txt"]);
    const all = (await Promise.all([...entries.values()].map((entry) => entry.text()))).join("\n");
    for (const excluded of [
      "hidden note text",
      "private title",
      "implementation",
      "private fixture",
      root,
    ])
      expect(all).not.toContain(excluded);
    expect(all).toContain("main.ts");
    expect(await Bun.file(join(repo, "main.ts")).text()).toBe("source edits\n");
  }, 30000);
});
