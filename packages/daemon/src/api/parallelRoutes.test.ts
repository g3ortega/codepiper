import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isRecordedParallelFailure,
  type ParallelComparison,
  type ParallelLaunch,
  type ParallelRunSlot,
} from "@codepiper/core/src/parallel";
import { LAUNCH_HEADER } from "@codepiper/core/src/sessionLaunch";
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
  const launch = (options: unknown, launchId?: string) =>
    handleLaunch(
      new Request("http://localhost/parallel", {
        method: "POST",
        headers: launchId === undefined ? undefined : { [LAUNCH_HEADER]: launchId },
        body: JSON.stringify(options),
      }),
      ctx
    );

  async function expectConflict(response: Response, id: string) {
    expect(response.status).toBe(409);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({
      runId: id,
      error: expect.stringContaining(`codepiper parallel show ${id}`),
    });
  }

  async function restart() {
    db.close();
    db = new Database(join(root, "db.sqlite"));
    await db.init();
    ctx.db = db;
  }

  async function leaveCheckout(options: CreateSessionOptions) {
    const { worktree, sessionIdOverride } = options;
    if (!(worktree && sessionIdOverride)) throw new Error("Missing plan");
    const cwd = GitUtils.getWorktreePath(options.cwd, sessionIdOverride);
    await GitUtils.createWorktree({ ...worktree, worktreePath: cwd, repoPath: options.cwd });
    return cwd;
  }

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
    db = new Database(join(root, "db.sqlite"));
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
      { ...good, models: [null] },
      { ...good, models: [null, {}] },
      { ...good, models: [{ model: "-bad" }, null] },
      { ...good, models: [{ model: "example", args: ["private"] }, null] },
      { ...good, models: [null, { effort: "invalid" }] },
      { ...good, providers: ["codex", "opencode"], models: [null, { model: "example" }] },
      { ...good, providers: Array(5).fill("codex") },
      { ...good, base: "--help" },
      { ...good, launchId: crypto.randomUUID() },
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

  test("a known unsupported model pair rejects the entire run before reservations or worktrees", async () => {
    writeFileSync(
      join(root, "codex"),
      `#!/bin/sh
echo '{"models":[{"slug":"fixture","visibility":"list","supported_reasoning_levels":[{"effort":"low"}]}]}'
`
    );
    const launchId = crypto.randomUUID();
    const body = {
      cwd: repo,
      providers: ["codex", "codex"],
      models: [
        { model: "custom", effort: "high" },
        { model: "fixture", effort: "high" },
      ],
    };
    const response = await launch(body, launchId);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("Terminal 2");
    expect(db.parallelHistory.runIdForLaunch(launchId)).toBeUndefined();
    expect(db.listSessions()).toHaveLength(0);
    expect(existsSync(`${repo}-worktrees`)).toBe(false);
    body.models[1] = { model: "fixture", effort: "low" };
    const result = await launch(body, launchId);
    expect(result.ok).toBe(true);
    expect((await result.json()).group.models).toEqual(body.models);
  }, 15000);

  test("only canonical launch IDs are accepted and preflight failures consume none", async () => {
    const body = { cwd: repo, providers: ["codex", "opencode"] };
    const id = "abcabcab-1234-4567-8123-123456789abc";
    for (const invalid of [
      "",
      " ",
      "not-a-uuid",
      id.toUpperCase(),
      id.replace("-4567", "-1567"),
      id.replace("-8123", "-7123"),
      `${id}, ${id}`,
    ]) {
      expect((await launch(body, invalid)).status).toBe(400);
    }
    expect((await launch({ ...body, cwd: root }, id)).status).toBe(422);
    ctx.sessionManager.canStart = () => false;
    const full = await launch(body, id);
    expect(full.status).toBe(409);
    expect(await full.json()).not.toHaveProperty("runId");
    expect(db.parallelHistory.list()).toEqual([]);
    expect(db.parallelHistory.runIdForLaunch(id)).toBeUndefined();
    ctx.sessionManager.canStart = () => true;
    const result = await launch(body, id);
    expect(result.status).toBe(201);
    const { group } = (await result.json()) as ParallelLaunch;
    expect(group.launchId).toBe(id);
    expect(group.id).not.toBe(id);
    expect(group.members[0]?.branch).toBe(`codepiper/${group.id.slice(0, 12)}/1-codex`);
    expect(JSON.stringify(group.members)).not.toContain(id);
    expect(JSON.stringify(db.listSessions())).not.toContain(id);
    expect((await launch({}, id)).status).toBe(400);
    await expectConflict(await launch({ ...body, base: "bad-ref" }, id), group.id);

    const nextId = crypto.randomUUID();
    const next = await launch(body, nextId);
    expect(next.status).toBe(201);
    const second = (await next.json()).group;
    expect(second.label).toBe(group.label);
    expect(second.id).not.toBe(group.id);
    expect(second.launchId).toBe(nextId);
    expect(db.parallelHistory.runIdForLaunch(id)).toBe(group.id);
  }, 15000);

  test("concurrent requests launch one set of terminals even before the first reply", async () => {
    const id = crypto.randomUUID();
    const body = { cwd: repo, providers: ["codex", "opencode"], label: "same name" };
    const create = ctx.sessionManager.createSession;
    const gate = Promise.withResolvers<void>();
    let calls = 0;
    ctx.sessionManager.createSession = async (options) => {
      calls++;
      if (calls > 2) throw new Error("duplicate launch");
      await gate.promise;
      return create(options);
    };
    const attempts = [launch(body, id), launch(body, id)];
    const firstReply = await Promise.race(attempts);
    const { groups } = await (await handleList(get(), ctx)).json();
    ctx.sessionManager.canStart = () => false;
    const replay = await launch({ ...body, providers: ["codex", "codex"], cwd: root }, id);
    gate.resolve();
    const replies = await Promise.all(attempts);
    expect(replies.map((res) => res.status).sort()).toEqual([201, 409]);
    expect(calls).toBe(2);
    expect(groups).toHaveLength(1);
    expect(groups[0].launchId).toBe(id);
    expect(groups[0].slots.map((slot: ParallelRunSlot) => slot.state)).toEqual([
      "starting",
      "starting",
    ]);
    const accepted = replies.find((res) => res.status === 201);
    if (!accepted) throw new Error("No recorded launch");
    const { group } = (await accepted.json()) as ParallelLaunch;
    expect(group.id).toBe(groups[0].id);
    await expectConflict(firstReply, group.id);
    await expectConflict(replay, group.id);
    await restart();
    await expectConflict(await launch(body, id), group.id);
    expect(db.listSessions()).toHaveLength(2);
    expect(db.parallelHistory.list()).toHaveLength(1);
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

  test("a failed reservation stops all terminal launches", async () => {
    db.db.exec(`CREATE TEMP TRIGGER fail_reservation BEFORE INSERT ON parallel_slots
      WHEN NEW.position = 1 BEGIN SELECT RAISE(ABORT, 'private diagnostic'); END`);
    const launchId = crypto.randomUUID();
    const response = await launch({ cwd: repo, providers: ["codex", "codex"] }, launchId);
    expect(response.status).toBe(500);
    expect(db.parallelHistory.runIdForLaunch(launchId)).toBeUndefined();
    expect(await response.json()).toEqual({
      error: "Could not save the run. No terminals were launched.",
    });
    expect((await (await handleList(get(), ctx)).json()).groups).toEqual([]);
    expect(existsSync(`${repo}-worktrees`)).toBe(false);
  }, 15000);

  test("a lost partial response preserves the original base, session and failed checkout", async () => {
    const original = git(repo, "rev-parse", "HEAD");
    const models = [{ model: "example", effort: "high" }, { effort: "low" }];
    const seen: unknown[] = [];
    const create = ctx.sessionManager.createSession;
    ctx.sessionManager.createSession = async (options) => {
      if (!options.parallel) throw new Error("Missing candidate index");
      seen[options.parallel.index] = { model: options.model, effort: options.effort };
      if (options.parallel.index === 0) return create(options);
      const cwd = await leaveCheckout(options);
      writeFileSync(join(cwd, "main.ts"), "unregistered edit\n");
      throw new Error("sensitive error text");
    };
    const launchId = crypto.randomUUID();
    const body = { cwd: repo, providers: ["codex", "codex"], models, label: "private label" };
    const started = await (await launch(body, launchId)).json();
    expect(started.group.models).toEqual(models);
    expect(seen).toEqual(models);
    await restart();
    const list = await (await handleList(get(), ctx)).json();
    expect(list.groups).toHaveLength(1);
    const [group] = list.groups;
    expect(group.launchId).toBe(launchId);
    expect(group.models).toEqual(models);
    await expectConflict(await launch(body, launchId), group.id);
    expect(group.slots.map((slot: ParallelRunSlot) => slot.state)).toEqual(["started", "failed"]);
    expect(group.slots[1].checkout).toBeUndefined();
    expect(group.members).toHaveLength(1);
    const [a, b] = group.slots;
    expect(db.getSession(b.id)).toBeUndefined();
    expect(JSON.stringify(db.query("SELECT * FROM parallel_slots"))).not.toContain("sensitive");
    expect(JSON.stringify(db.query("SELECT * FROM parallel_runs"))).not.toContain("sensitive");
    writeFileSync(join(repo, "main.ts"), "later edit\n");
    git(repo, "commit", "-am", "advance source HEAD");
    writeFileSync(join(a.cwd, "main.ts"), "registered edit\n");
    const detail = async () =>
      (await (await handleCompare(get(), ctx, group.id)).json()) as ParallelComparison;
    const comparison = await detail();
    expect(comparison.launchId).toBe(launchId);
    expect(comparison.baseCommit).toBe(original);
    expect(comparison.slots?.map((item) => item.checkout)).toEqual(["available", "available"]);
    expect(comparison.members).toHaveLength(1);
    expect(comparison.retained?.[0]).toMatchObject({ id: b.id, index: 1, head: original });
    expect(comparison.retained?.[0]).not.toHaveProperty("status");
    expect(comparison.overlaps).toEqual([{ path: "main.ts", indexes: [0, 1] }]);
    const patch = (left: string, right: string) =>
      handlePatch(get({ left, right, path: "main.ts" }), ctx, group.id);
    const diff = await (await patch(a.id, b.id)).json();
    expect(Bun.diff.applyPatch("registered edit\n", diff.patch)).toBe("unregistered edit\n");
    expect((await (await patch(b.id, a.id)).json()).patch).toContain("+registered edit");

    const archive = await handleArchive(get(), ctx, group.id);
    const entries = await new Bun.Archive(await archive.bytes()).files();
    const review = entries.get("review.json");
    const report = entries.get("summary.txt");
    if (!(review && report)) throw new Error("Missing parallel report");
    const manifest = JSON.parse(await review.text());
    expect(manifest.slots[1]).toMatchObject({ state: "failed", checkout: "available" });
    expect(manifest.retained[0].files[0].path).toBe("main.ts");
    const summary = await report.text();
    expect(summary).toContain("2. codex  failed, checkout available");
    for (const excluded of [
      launchId,
      a.id,
      b.id,
      "sensitive",
      "private label",
      "registered edit",
      root,
    ])
      expect(JSON.stringify(manifest) + summary).not.toContain(excluded);

    git(a.cwd, "switch", "-c", "alternate");
    expect((await detail()).members[0]?.currentBranch).toBe("alternate");
    git(b.cwd, "switch", "-c", "different");
    expect((await detail()).slots?.[1]?.checkout).toBe("unverified");
    expect((await patch("base", b.id)).status).toBe(422);
    expect((await patch("base", a.id)).status).toBe(200);
    git(b.cwd, "switch", b.branch);
    renameSync(b.cwd, join(root, "moved"));
    // Same planned directory, branch and starting commit, different Git repository.
    const other = join(root, "different repo");
    git(root, "clone", "--quiet", "--local", "--no-hardlinks", repo, other);
    git(other, "worktree", "add", "-b", b.branch, b.cwd, original);
    expect((await detail()).slots?.[1]?.checkout).toBe("unverified");
    expect((await patch("base", b.id)).status).toBe(422);
    renameSync(b.cwd, join(root, "different checkout"));
    symlinkSync(a.cwd, b.cwd);
    const replaced = await detail();
    expect(replaced.retained).toEqual([]);
    expect(replaced.slots?.[1]?.checkout).toBe("unverified");
    expect(replaced.members[0]?.files).toHaveLength(1);
    expect((await patch("base", b.id)).status).toBe(422);
  }, 30000);

  test("all-failed run still has an ID and verified files after restart", async () => {
    ctx.sessionManager.createSession = async (options) => {
      if (options.parallel?.index === 0) await leaveCheckout(options);
      throw new Error("private diagnostic");
    };
    const launchId = crypto.randomUUID();
    const body = { cwd: repo, providers: ["codex", "opencode"] };
    const response = await launch(body, launchId);
    expect(response.status).toBe(500);
    const data = await response.json();
    expect(isRecordedParallelFailure(data)).toBe(true);
    expect(JSON.stringify(data)).not.toContain("private diagnostic");
    expect(data.group.members).toEqual([]);
    expect(data.group.launchId).toBe(launchId);
    expect(data.failures).toHaveLength(2);
    await restart();
    const { groups } = await (await handleList(get(), ctx)).json();
    expect(groups).toEqual([data.group]);
    const run = groups[0];
    await expectConflict(await launch(body, launchId), run.id);
    const comparison = await (await handleCompare(get(), ctx, run.id)).json();
    expect(comparison.slots.map((slot: ParallelRunSlot) => slot.checkout)).toEqual([
      "available",
      "missing",
    ]);
    expect(comparison.retained).toHaveLength(1);
    expect(comparison.members).toEqual([]);
    expect(db.listSessions()).toEqual([]);
    db.db.run("UPDATE parallel_slots SET updated_at = 1");
    db.cleanupOldSessions(1000);
    expect((await handleCompare(get(), ctx, run.id)).status).toBe(404);
    expect(existsSync(run.slots[0].cwd)).toBe(true);
    const retry = await launch(body, launchId);
    expect(retry.status).toBe(500);
    expect((await retry.json()).group.id).not.toBe(run.id);
  }, 15000);

  test("an interrupted reservation can compare an existing checkout without relaunching", async () => {
    const run = {
      id: crypto.randomUUID(),
      launchId: crypto.randomUUID(),
      repoRoot: repo,
      baseCommit: git(repo, "rev-parse", "HEAD"),
      providers: ["codex", "opencode"] as ParallelLaunch["group"]["providers"],
      label: "Interrupted",
      createdAt: new Date().toISOString(),
    };
    const a = crypto.randomUUID();
    const cwd = GitUtils.getWorktreePath(repo, a);
    db.parallelHistory.reserve(run, [a, crypto.randomUUID()]);
    await GitUtils.createWorktree({
      repoPath: repo,
      worktreePath: cwd,
      createBranch: true,
      branch: `codepiper/${run.id.slice(0, 12)}/1-codex`,
      startPoint: run.baseCommit,
    });
    await restart();
    writeFileSync(join(cwd, "main.ts"), "saved edit\n");
    await expectConflict(
      await launch({ cwd: repo, providers: run.providers }, run.launchId),
      run.id
    );
    const detail = await (await handleCompare(get(), ctx, run.id)).json();
    expect(detail.slots[0]).toMatchObject({ id: a, state: "interrupted", checkout: "available" });
    expect(detail.slots[1]).toMatchObject({ state: "interrupted", checkout: "missing" });
    const patch = await handlePatch(get({ right: a, path: "main.ts" }), ctx, run.id);
    expect((await patch.json()).patch).toContain("+saved edit");
    expect(db.listSessions()).toEqual([]);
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
    expect(group).not.toHaveProperty("launchId");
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
