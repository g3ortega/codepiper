import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "./db";

describe("session launch storage", () => {
  let db: Database;
  let dir: string;
  function reserve() {
    const launchId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    expect(db.sessionLaunches.reserve(launchId, sessionId)).toBe(true);
    return { launchId, sessionId };
  }

  async function open() {
    db = new Database(join(dir, "history.sqlite"));
    await db.init();
  }

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cp-launch-"));
    await open();
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("schema upgrades leave old sessions alone and reserve a reference once per namespace", async () => {
    const id = crypto.randomUUID();
    db.createSession({ id, cwd: dir, provider: "codex", status: "STOPPED" });
    db.db.exec("DROP TRIGGER session_launch_removed; DROP TABLE session_launches");
    db.close();
    await open();
    expect(db.getSession(id)?.status).toBe("STOPPED");
    expect(db.sessionLaunches.get(id)).toBeUndefined();
    const { launchId, sessionId } = reserve();
    expect(db.sessionLaunches.reserve(launchId, crypto.randomUUID())).toBe(false);
    expect(() => db.sessionLaunches.reserve(crypto.randomUUID(), sessionId)).toThrow();
    const runId = crypto.randomUUID();
    db.parallelHistory.reserve(
      {
        id: runId,
        label: "fixture",
        repoRoot: dir,
        launchId,
        providers: ["codex", "codex"],
        createdAt: new Date().toISOString(),
        baseCommit: "b".repeat(40),
      },
      [crypto.randomUUID(), crypto.randomUUID()]
    );
    db.createSession({ id: sessionId, cwd: dir, provider: "codex", status: "STARTING" });
    // Registration committed but the launch callback never ran.
    db.close();
    await open();
    expect(db.sessionLaunches.get(launchId)).toEqual({ launchId, sessionId, state: "registered" });
    db.deleteSession(sessionId);
    expect(db.sessionLaunches.get(launchId)).toBeUndefined();
    expect(db.parallelHistory.runIdForLaunch(launchId)).toBe(runId);
    expect(db.sessionLaunches.reserve(launchId, crypto.randomUUID())).toBe(true);
  });

  test("retention protects active starts and follows the session's existing protections", async () => {
    const pending = reserve();
    const failed = reserve();
    const registered = reserve();
    db.db.run("UPDATE session_launches SET updated_at = 1");
    db.sessionLaunches.finish(failed.sessionId, true);
    db.createSession({
      id: registered.sessionId,
      cwd: dir,
      provider: "codex",
      status: "STOPPED",
      createdAt: new Date(1),
    });
    db.sessionLaunches.finish(registered.sessionId, false);
    const managedIds = [registered.sessionId];
    expect(db.cleanupOldSessions(60_000, { managedIds })).toHaveLength(0);
    expect(db.sessionLaunches.get(failed.launchId)?.state).toBe("failed");
    db.db.run("UPDATE session_launches SET updated_at = 1");
    expect(db.cleanupOldSessions(0)).toHaveLength(0);
    expect(db.query("SELECT * FROM session_launches")).toHaveLength(3);
    expect(db.cleanupOldSessions(60_000, { managedIds })).toHaveLength(0);
    expect(db.sessionLaunches.get(failed.launchId)).toBeUndefined();
    expect(db.sessionLaunches.get(pending.launchId)?.state).toBe("starting");
    expect(db.sessionLaunches.get(registered.launchId)?.state).toBe("registered");
    expect(db.cleanupOldSessions(60_000)).toHaveLength(1);
    expect(db.sessionLaunches.get(registered.launchId)).toBeUndefined();
    db.close();
    await open();
    expect(db.sessionLaunches.get(pending.launchId)).toEqual({
      launchId: pending.launchId,
      state: "interrupted",
    });
    expect(db.cleanupOldSessions(60_000)).toHaveLength(0);
    expect(db.sessionLaunches.get(pending.launchId)).toBeUndefined();
  });

  test("each maintenance pass bounds the number of unregistered attempts removed", () => {
    for (let n = 0; n < 3; n++) db.sessionLaunches.finish(reserve().sessionId, true);
    db.db.run("UPDATE session_launches SET updated_at = 1");
    expect(db.cleanupOldSessions(1000, { limit: 1 })).toHaveLength(0);
    expect(db.query("SELECT * FROM session_launches")).toHaveLength(2);
  });
});
