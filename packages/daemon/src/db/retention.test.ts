import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Database } from "./db";
import { previewRetention, SESSION_RETENTION_MS } from "./retention";
import { createWorkflowDb } from "./workflowDb";

describe("startup preview", () => {
  const now = 1_800_000_000_000;
  const cutoff = now - SESSION_RETENTION_MS;
  let db: Database;

  function save(id: string, status: "STOPPED" | "CRASHED" | "RUNNING", updated = cutoff - 1) {
    db.createSession({ id, provider: "codex", status, cwd: "/fixture" });
    db.db.run("UPDATE sessions SET updated_at = ? WHERE id = ?", [updated, id]);
    db.insertEvent({ sessionId: id, type: "saved", source: "hook", payload: {} });
    db.db.run(
      "INSERT INTO transcript_content (session_id,role,content,timestamp) VALUES (?, 'user', 'note', ?)",
      [id, updated]
    );
  }

  beforeEach(async () => {
    db = new Database();
    await db.init();
    save("crash", "CRASHED");
    save("finished", "STOPPED");
    save("boundary", "STOPPED", cutoff);
    save("live", "RUNNING");
    const workflow = createWorkflowDb(db);
    workflow.createWorkflow({ id: "test", name: "test", definition: {} });
    for (const status of ["pending", "running", "completed"] as const) {
      workflow.createExecution({ id: status, workflowId: "test", status });
      if (status !== "completed") save(status, "STOPPED");
      for (const stepName of ["first", "second"]) {
        workflow.createStep({
          executionId: status,
          stepName,
          sessionId: status === "completed" ? "finished" : status,
          status: "completed",
        });
      }
    }
  });

  afterEach(() => db.close());

  function reserveLaunches() {
    for (const id of ["crash", "live", "no-terminal", "fresh"]) {
      db.sessionLaunches.reserve(crypto.randomUUID(), id);
      db.sessionLaunches.finish(id, true);
    }
    db.db.run(
      "UPDATE session_launches SET updated_at = CASE WHEN session_id = 'no-terminal' THEN 1 ELSE ? END",
      [now]
    );
    db.parallelHistory.reserve(
      {
        id: "run",
        repoRoot: "/fixture",
        label: "test",
        baseCommit: "a".repeat(40),
        providers: ["codex", "codex", "codex", "codex"],
        createdAt: new Date(now).toISOString(),
      },
      ["finished", "running", "missing", "recent"]
    );
    db.db.run(
      "UPDATE parallel_slots SET updated_at = CASE WHEN id IN ('missing', 'running') THEN 1 ELSE ? END",
      [now]
    );
    for (const id of ["finished", "running", "missing", "recent"])
      db.parallelHistory.finish(id, false);
  }

  test("rolls back expired launch records if a session cannot be removed", () => {
    reserveLaunches();
    const before = previewRetention(db.db, cutoff);
    db.db.run(`CREATE TRIGGER hold_sessions BEFORE DELETE ON sessions
      BEGIN SELECT RAISE(ABORT, 'simulate interrupted cleanup'); END`);
    const clock = spyOn(Date, "now").mockReturnValue(now);
    try {
      expect(() => db.cleanupOldSessions(SESSION_RETENTION_MS)).toThrow(
        "simulate interrupted cleanup"
      );
    } finally {
      clock.mockRestore();
    }
    expect(previewRetention(db.db, cutoff)).toEqual(before);
    expect(db.query("PRAGMA foreign_key_check")).toEqual([]);
  });

  test("matches cleanup, including linked records and failed starts, without counting a step twice", () => {
    reserveLaunches();
    const impact = previewRetention(db.db, cutoff);
    expect(impact).toEqual({
      totalSessions: 6,
      protectedByWorkflow: 2,
      sessions: 2,
      events: 2,
      transcriptEntries: 2,
      singleLaunches: 2,
      parallelSlots: 2,
    });
    expect(db.listSessions().length).toBe(6);
    const clock = spyOn(Date, "now").mockReturnValue(now);
    try {
      expect(db.cleanupOldSessions(SESSION_RETENTION_MS)).toBe(impact.sessions);
    } finally {
      clock.mockRestore();
    }
    expect(db.query("SELECT id FROM sessions ORDER BY id")).toEqual(
      ["boundary", "live", "pending", "running"].map((id) => ({ id }))
    );
    expect(db.query("SELECT id FROM parallel_slots ORDER BY id")).toEqual([
      { id: "recent" },
      { id: "running" },
    ]);
    expect(db.query("SELECT session_id FROM session_launches ORDER BY session_id")).toEqual([
      { session_id: "fresh" },
      { session_id: "live" },
    ]);
    expect(db.query("SELECT * FROM events")).toHaveLength(4);
    expect(db.query("SELECT * FROM transcript_content")).toHaveLength(4);
    expect(db.query("PRAGMA foreign_key_check")).toEqual([]);
    expect(previewRetention(db.db, cutoff)).toMatchObject({
      sessions: 0,
      singleLaunches: 0,
      parallelSlots: 0,
    });
  });

  test("kept sessions protect their launch records, slots and messages until explicitly released", () => {
    reserveLaunches();
    db.setSessionKept("finished", true);
    db.setSessionKept("crash", true);
    expect(previewRetention(db.db, cutoff)).toMatchObject({
      sessions: 0,
      events: 0,
      transcriptEntries: 0,
      singleLaunches: 1,
      parallelSlots: 1,
    });
    const clock = spyOn(Date, "now").mockReturnValue(now);
    try {
      expect(db.cleanupOldSessions(SESSION_RETENTION_MS, { limit: 1 })).toBe(0);
      expect(db.query("SELECT id FROM parallel_slots WHERE id = 'finished'")).toHaveLength(1);
      expect(
        db.query("SELECT session_id FROM session_launches WHERE session_id = 'crash'")
      ).toHaveLength(1);
      expect(db.query("SELECT * FROM events")).toHaveLength(6);
      expect(db.query("SELECT * FROM transcript_content")).toHaveLength(6);
      expect(db.setSessionKept("finished", false)).toBe(true);
      expect(previewRetention(db.db, cutoff)).toMatchObject({
        sessions: 1,
        events: 1,
        transcriptEntries: 1,
        singleLaunches: 0,
        parallelSlots: 1,
      });
      expect(db.cleanupOldSessions(SESSION_RETENTION_MS)).toBe(1);
      expect(db.getSession("finished")).toBeUndefined();
      expect(db.getSession("crash")).toBeDefined();
      db.deleteSession("crash");
      expect(db.listKeptSessionIds().size).toBe(0);
      expect(db.query("PRAGMA foreign_key_check")).toEqual([]);
    } finally {
      clock.mockRestore();
    }
  });

  test("a disabled policy counts the existing sessions and never selects a row", () => {
    expect(previewRetention(db.db, null)).toEqual({
      totalSessions: 6,
      protectedByWorkflow: 0,
      sessions: 0,
      events: 0,
      transcriptEntries: 0,
      singleLaunches: 0,
      parallelSlots: 0,
    });
  });
});
