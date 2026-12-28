import { Database as Sqlite } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ParallelGroup, ParallelRun } from "@codepiper/core/src/parallel";
import { handleList } from "../api/parallelRoutes";
import { Database } from "./db";

const run: ParallelRun & { repoRoot: string } = {
  id: crypto.randomUUID(),
  label: "Recovery fixture",
  repoRoot: "/test/repository",
  baseCommit: "a".repeat(40),
  createdAt: new Date().toISOString(),
  providers: ["codex", "codex", "opencode"],
};
const ids = run.providers.map(() => crypto.randomUUID());
const session = {
  id: ids[0],
  provider: "codex",
  status: "STOPPED",
  cwd: `/test/repository-worktrees/${ids[0]}`,
  metadata: {
    parallel: { ...run, index: 0 },
    worktree: { repoRoot: run.repoRoot, branch: "candidate" },
    launch: { args: ["sensitive"] },
  },
} as const;

describe("parallel launch history", () => {
  let db: Database;
  let dir: string;
  let path: string;
  const read = async () => {
    const response = await handleList(new Request("http://localhost/parallel"), {
      db,
      sessionManager: { getSession: () => undefined } as unknown as Parameters<
        typeof handleList
      >[1]["sessionManager"],
    });
    const { groups } = (await response.json()) as { groups: ParallelGroup[] };
    return groups;
  };
  const reopen = async () => {
    db.close();
    db = new Database(path);
    await db.init();
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "parallel-history-"));
    path = join(dir, "test.sqlite");
    db = new Database(path);
    await db.init();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("an old database gains plan tables without inventing a reason for a missing slot", async () => {
    const legacy = new Sqlite(join(dir, "legacy.sqlite"));
    legacy.exec(`CREATE TABLE sessions (
      id TEXT PRIMARY KEY, provider TEXT NOT NULL, cwd TEXT NOT NULL, status TEXT NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, pid INTEGER, pty_cols INTEGER,
      pty_rows INTEGER, transcript_path TEXT, metadata_json TEXT
    )`);
    legacy
      .query(
        "INSERT INTO sessions (id,provider,cwd,status,created_at,updated_at,metadata_json) VALUES (?,?,?,?,?,?,?)"
      )
      .run(
        session.id,
        session.provider,
        session.cwd,
        session.status,
        11,
        12,
        JSON.stringify(session.metadata)
      );
    legacy.close();
    path = join(dir, "legacy.sqlite");
    await reopen();
    expect((await read())[0]?.slots?.map((slot) => slot.state)).toEqual([
      "started",
      "unknown",
      "unknown",
    ]);
    expect(db.getSession(session.id)?.updatedAt.getTime()).toBe(12);
    expect(db.parallelHistory.list()).toEqual([]);
    db.parallelHistory.reserve(
      { ...run, id: crypto.randomUUID() },
      run.providers.map(() => crypto.randomUUID())
    );
    await reopen();
    expect(await read()).toHaveLength(2);
    expect(db.query("PRAGMA foreign_key_check")).toEqual([]);
  });

  test("reservation is atomic and has no foreign key dependency on future sessions", () => {
    const plan = { ...run, launchId: crypto.randomUUID() };
    expect(() => db.parallelHistory.reserve(plan, [ids[0], ids[0], ids[2]])).toThrow();
    expect(db.query("SELECT id FROM parallel_runs")).toEqual([]);
    expect(db.query("SELECT id FROM parallel_slots")).toEqual([]);
    expect(db.parallelHistory.runIdForLaunch(plan.launchId)).toBeUndefined();
    db.parallelHistory.reserve(plan, ids);
    expect(db.parallelHistory.runIdForLaunch(plan.launchId)).toBe(run.id);
    expect(db.query("PRAGMA foreign_key_check")).toEqual([]);
  });

  test("a second reservation cannot take a retained launch ID or leave a second run", async () => {
    const launchId = crypto.randomUUID();
    db.parallelHistory.reserve({ ...run, launchId }, ids);
    const other = new Database(path);
    await other.init();
    try {
      expect(() =>
        other.parallelHistory.reserve(
          { ...run, id: crypto.randomUUID(), launchId },
          ids.map(() => crypto.randomUUID())
        )
      ).toThrow();
      expect(other.parallelHistory.runIdForLaunch(launchId)).toBe(run.id);
      expect(other.query("SELECT id FROM parallel_runs")).toEqual([{ id: run.id }]);
      expect(other.query("SELECT id FROM parallel_slots")).toHaveLength(ids.length);
    } finally {
      other.close();
    }
  });

  test("existing reservations gain no invented launch ID after migration", async () => {
    db.parallelHistory.reserve(run, ids);
    db.db.exec("DROP TABLE parallel_launch_ids");
    await reopen();
    expect((await read())[0]).not.toHaveProperty("launchId");
    const next = { ...run, id: crypto.randomUUID(), launchId: crypto.randomUUID() };
    db.parallelHistory.reserve(
      next,
      ids.map(() => crypto.randomUUID())
    );
    await reopen();
    expect(db.parallelHistory.runIdForLaunch(next.launchId)).toBe(next.id);
    expect(await read()).toHaveLength(2);
  });

  test("a restart distinguishes registered, rejected and interrupted slots", async () => {
    db.parallelHistory.reserve(run, ids);
    const slots = (await read())[0]?.slots;
    expect(slots?.map((slot) => slot.state)).toEqual(["starting", "starting", "starting"]);
    db.createSession(session);
    db.parallelHistory.finish(ids[1], true);
    // Exit between session registration and its callback, while C is still pending.
    await reopen();
    const [group] = await read();
    expect(group?.slots?.map((slot) => slot.state)).toEqual(["started", "failed", "interrupted"]);
    expect(group?.slots?.map((slot) => slot.id)).toEqual(ids);
    expect(group?.slots?.[2]?.cwd).toBe(`/test/repository-worktrees/${ids[2]}`);
    expect(group?.members.map((item) => item.id)).toEqual([session.id]);
    expect(JSON.stringify(group)).not.toContain("sensitive");
    expect(JSON.stringify(group)).not.toContain("checkout");
  });

  test("closed attempts age out per slot without extending session retention", async () => {
    const launchId = crypto.randomUUID();
    db.parallelHistory.reserve({ ...run, launchId }, ids);
    db.createSession(session);
    db.parallelHistory.finish(ids[0], false);
    db.parallelHistory.finish(ids[1], true);
    db.db.run("UPDATE parallel_slots SET updated_at = 1");
    db.db.run("UPDATE sessions SET updated_at = 1");
    expect(db.cleanupOldSessions(0)).toHaveLength(0);
    expect(db.query("SELECT id FROM parallel_slots")).toHaveLength(3);
    expect(db.cleanupOldSessions(1000, { managedIds: [session.id] })).toHaveLength(0);
    const [partial] = await read();
    expect(partial?.slots?.map((slot) => slot.state)).toEqual(["started", "expired", "starting"]);
    expect(partial?.slots?.[1]).toEqual({ index: 1, provider: "codex", state: "expired" });
    expect(JSON.stringify(partial)).not.toContain(ids[1]);
    expect(db.cleanupOldSessions(1000)).toHaveLength(1);
    expect((await read())[0]?.slots?.[0]?.state).toBe("expired");
    await reopen();
    expect(db.parallelHistory.runIdForLaunch(launchId)).toBe(run.id);
    expect(db.cleanupOldSessions(1000)).toHaveLength(0);
    expect(await read()).toEqual([]);
    expect(db.query("SELECT id FROM parallel_runs")).toHaveLength(0);
    expect(db.parallelHistory.runIdForLaunch(launchId)).toBeUndefined();
    expect(db.query("PRAGMA foreign_key_check")).toEqual([]);
  });

  test("the maintenance batch bound also applies to failed and abandoned positions", async () => {
    db.parallelHistory.reserve(run, ids);
    for (const id of ids) db.parallelHistory.finish(id, true);
    db.db.run("UPDATE parallel_slots SET updated_at = 1");
    expect(db.cleanupOldSessions(1000, { limit: 1 })).toHaveLength(0);
    expect(db.query("SELECT id FROM parallel_slots")).toHaveLength(2);
    db.cleanupOldSessions(1000);
    expect(await read()).toEqual([]);
  });
});
