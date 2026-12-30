import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { SessionHandle, SessionStatus } from "@codepiper/core";
import { Database } from "./db/db";
import { sessionRetention } from "./db/retention";
import { createWorkflowDb } from "./db/workflowDb";
import { reconcileStartupHistory, startSessionCleanup } from "./maintenance";

const DAY_MS = 86_400_000;

describe("session cleanup", () => {
  let db: Database;
  let managed: SessionHandle[];
  const forgetSessions = mock((_ids: string[]) => {});
  const now = 1_800_000_000_000;
  const cutoff = now - 24 * 60 * 60 * 1000;

  beforeEach(async () => {
    db = new Database(":memory:");
    await db.init();
    managed = [];
    forgetSessions.mockClear();
  });

  afterEach(() => db.close());

  function insert(id: string, status: SessionStatus, updatedAt = cutoff - 1) {
    db.createSession({ id, status, provider: "codex", cwd: "/fixture" });
    db.db.query("UPDATE sessions SET updated_at = ? WHERE id = ?").run(updatedAt, id);
  }

  function assistant(sessionId: string, timestamp: Date) {
    return db.insertEvent({
      sessionId,
      timestamp,
      type: "assistant",
      source: "transcript",
      payload: { message: { model: "example", usage: { input_tokens: 5, output_tokens: 9 } } },
    });
  }

  function usage(sessionId: string) {
    return db.db
      .query<{ eventId: number; timestamp: number; totalTokens: number; model: string }, [string]>(
        `SELECT event_id AS eventId, timestamp, total_tokens AS totalTokens, model
         FROM token_usage WHERE session_id = ? ORDER BY id`
      )
      .all(sessionId);
  }

  test("a restart restores missing usage once at its original event time", () => {
    insert("keep", "STOPPED");
    insert("remove", "CRASHED");
    const then = new Date(123456789);
    const eventId = assistant("keep", then);
    const laterId = assistant("keep", new Date(then.getTime() + 1));
    assistant("remove", then);
    const clock = spyOn(Date, "now").mockReturnValue(now);
    try {
      expect(reconcileStartupHistory(db, DAY_MS, ["keep"])).toEqual({
        cleaned: ["remove"],
        backfilled: 2,
      });
      expect(reconcileStartupHistory(db, 0, [])).toEqual({ cleaned: [], backfilled: 0 });
    } finally {
      clock.mockRestore();
    }
    const sample = { totalTokens: 14, model: "example" };
    expect(usage("keep")).toEqual([
      { eventId, timestamp: then.getTime(), ...sample },
      { eventId: laterId, timestamp: then.getTime() + 1, ...sample },
    ]);
    expect(usage("remove")).toHaveLength(0);
  });

  test("an unreadable transcript row does not hide later usage when retention is off", () => {
    insert("old", "STOPPED");
    const bad = assistant("old", new Date(1));
    db.db.run("UPDATE events SET payload_json = ? WHERE id = ?", ["{", bad]);
    const good = assistant("old", new Date(2));
    expect(reconcileStartupHistory(db, 0, [])).toEqual({ cleaned: [], backfilled: 1 });
    expect(usage("old").map((row) => row.eventId)).toEqual([good]);
  });

  test("a transcript row without its session is skipped, not a reason to stay down", () => {
    insert("keep", "STOPPED", now);
    insert("lost", "STOPPED", now);
    assistant("lost", new Date(1));
    const good = assistant("keep", new Date(2));
    db.db.run("PRAGMA foreign_keys = OFF");
    db.db.run("DELETE FROM sessions WHERE id = 'lost'");
    db.db.run("PRAGMA foreign_keys = ON");
    expect(reconcileStartupHistory(db, 0, [])).toEqual({ cleaned: [], backfilled: 1 });
    expect(usage("keep").map((row) => row.eventId)).toEqual([good]);
    expect(db.getEventsBySessionId("lost")).toHaveLength(1);
  });

  test("a failed usage write rolls back cleanup and leaves both events available to retry", () => {
    insert("expired", "STOPPED", 1);
    insert("keep", "RUNNING");
    assistant("keep", new Date(1234));
    assistant("expired", new Date(1000));
    db.db.run(`CREATE TRIGGER protect_usage BEFORE INSERT ON token_usage
      BEGIN SELECT RAISE(ABORT, 'simulate usage write failure'); END`);
    expect(() => reconcileStartupHistory(db, DAY_MS, [])).toThrow("simulate usage write failure");
    expect(db.getSession("expired")).toBeDefined();
    expect(db.getEventsBySessionId("expired")).toHaveLength(1);
    expect(usage("keep")).toHaveLength(0);
    db.db.run("DROP TRIGGER protect_usage");
    expect(reconcileStartupHistory(db, DAY_MS, [])).toEqual({
      cleaned: ["expired"],
      backfilled: 1,
    });
    expect(db.getSession("expired")).toBeUndefined();
  });

  function start(
    intervalMinutes: string | undefined,
    hasPendingRequests = () => false,
    retentionMs = DAY_MS
  ) {
    const cancel = mock(() => {});
    const schedule = mock((_tick: () => void, _ms: number) => cancel);
    const stop = startSessionCleanup(
      {
        db,
        sessionManager: { listSessions: () => managed, forgetSessions },
        intervalMinutes,
        hasPendingRequests,
        retentionMs,
      },
      schedule
    );
    const tick = () => {
      const callback = schedule.mock.calls[0]?.[0];
      if (!callback) throw new Error("No scheduled task");
      const clock = spyOn(Date, "now").mockReturnValue(now);
      try {
        callback();
      } finally {
        clock.mockRestore();
      }
    };
    return { schedule, cancel, tick, stop };
  }

  test("keeps history unless a cutoff is set and never logs an invalid value", () => {
    const warning = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(sessionRetention(undefined).ms).toBe(0);
      expect(sessionRetention(" 48 ").ms).toBe(172_800_000);
      expect(sessionRetention("0").ms).toBe(0);
      expect(warning).not.toHaveBeenCalled();
      for (const value of ["", "  ", "-1", "12.5", "1e3", "48private", "999999999999"]) {
        expect(sessionRetention(value).ms).toBe(0);
      }
      expect(warning).toHaveBeenCalledTimes(7);
      expect(JSON.stringify(warning.mock.calls)).not.toContain("private");
    } finally {
      warning.mockRestore();
    }
  });

  test("zero retention preserves old history at startup and prevents scheduling", () => {
    insert("kept", "CRASHED", 1);
    db.insertEvent({ sessionId: "kept", source: "hook", type: "fixture", payload: {} });
    const warning = spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const hours of [undefined, "0"]) {
        const retention = sessionRetention(hours).ms;
        expect(db.cleanupOldSessions(retention)).toHaveLength(0);
        expect(start("5", () => false, retention).schedule).not.toHaveBeenCalled();
      }
      expect(warning.mock.calls.flat().join()).toContain("until CODEPIPER_RETENTION_HOURS");
    } finally {
      warning.mockRestore();
    }
    expect(db.getEventsBySessionId("kept")).toHaveLength(1);
  });

  test("startup and scheduled passes share a custom cutoff and retain the exact boundary", () => {
    const retention = sessionRetention("48").ms;
    const boundary = now - retention;
    insert("old", "STOPPED", boundary - 1);
    insert("edge", "CRASHED", boundary);
    insert("one-day", "STOPPED");
    const clock = spyOn(Date, "now").mockReturnValue(now);
    try {
      expect(db.cleanupOldSessions(retention)).toHaveLength(1);
      expect(db.getSession("old")).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
    insert("expired", "CRASHED", boundary - 1);
    start("1", () => false, retention).tick();
    expect(forgetSessions.mock.calls).toEqual([[["expired"]]]);
    expect(
      db
        .listSessions()
        .map(({ id }) => id)
        .sort()
    ).toEqual(["edge", "one-day"]);
  });

  test("startup retains history and step links for pending and running workflows", () => {
    const workflow = createWorkflowDb(db);
    workflow.createWorkflow({ id: "example", name: "example", definition: {} });
    for (const status of ["pending", "running", "completed"] as const) {
      insert(status, "STOPPED", 1);
      db.insertEvent({ sessionId: status, source: "hook", type: "fixture", payload: {} });
      workflow.createExecution({ id: status, workflowId: "example", status });
      workflow.createStep({
        executionId: status,
        stepName: "step",
        sessionId: status,
        status: "completed",
      });
    }
    expect(db.cleanupOldSessions(DAY_MS)).toHaveLength(1);
    expect(
      db.query("SELECT execution_id, session_id FROM workflow_steps ORDER BY execution_id")
    ).toEqual([
      { execution_id: "completed", session_id: null },
      { execution_id: "pending", session_id: "pending" },
      { execution_id: "running", session_id: "running" },
    ]);
    expect(db.getEventsBySessionId("running")).toHaveLength(1);
    expect(db.getEventsBySessionId("pending")).toHaveLength(1);
    expect(db.getEventsBySessionId("completed")).toHaveLength(0);
    workflow.updateExecution("running", { status: "completed" });
    expect(db.cleanupOldSessions(DAY_MS)).toHaveLength(1);
    expect(db.getSession("running")).toBeUndefined();
    expect(db.getSession("pending")).toBeDefined();
    expect(db.query("PRAGMA foreign_key_check")).toEqual([]);
  });

  test("invalid cutoffs and nonpositive batch sizes cannot remove every row", () => {
    insert("kept", "STOPPED", 1);
    for (const value of [-1, 0, NaN, Infinity]) {
      expect(db.cleanupOldSessions(value)).toHaveLength(0);
      expect(db.cleanupOldSessions(DAY_MS, { limit: value })).toHaveLength(0);
    }
    expect(db.getSession("kept")).toBeDefined();
  });

  test("unset, zero, malformed and out-of-range values never schedule a deletion", () => {
    const warning = spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const value of [undefined, "", "  ", "0"]) {
        expect(start(value).schedule).not.toHaveBeenCalled();
      }
      expect(warning).not.toHaveBeenCalled();
      for (const value of ["-1", "0.5", "1e2", "2private", "Infinity", "1441", "999999999"]) {
        const { schedule, stop } = start(value);
        expect(schedule).not.toHaveBeenCalled();
        stop();
      }
      expect(warning).toHaveBeenCalledTimes(7);
      expect(JSON.stringify(warning.mock.calls)).not.toContain("private");
    } finally {
      warning.mockRestore();
    }
  });

  test("delays the first run, uses minute bounds and cancels once even during shutdown", () => {
    insert("old", "STOPPED");
    for (const value of ["1", " 1440 "]) {
      const { schedule, cancel, tick, stop } = start(value);
      expect(schedule).toHaveBeenCalledTimes(1);
      expect(schedule.mock.calls[0]?.[1]).toBe(Number(value) * 60_000);
      expect(db.getSession("old")).toBeDefined();
      stop();
      stop();
      expect(cancel).toHaveBeenCalledTimes(1);
      tick();
      expect(db.getSession("old")).toBeDefined();
    }
  });

  test("the real timer is unreferenced and cleared on stop", () => {
    const install = spyOn(globalThis, "setInterval");
    const clear = spyOn(globalThis, "clearInterval");
    let stop: (() => void) | undefined;
    try {
      stop = startSessionCleanup({
        db,
        sessionManager: { listSessions: () => managed, forgetSessions },
        intervalMinutes: "60",
        retentionMs: DAY_MS,
        hasPendingRequests: () => false,
      });
      const timer = install.mock.results[0];
      if (timer?.type !== "return") throw new Error("Expected a real timer");
      expect(timer.value.hasRef()).toBe(false);
      stop();
      expect(clear).toHaveBeenCalledWith(timer.value);
    } finally {
      stop?.();
      install.mockRestore();
      clear.mockRestore();
    }
  });

  test("only old terminal sessions expire, with their dependent rows", () => {
    insert("stopped", "STOPPED");
    insert("crashed", "CRASHED");
    insert("exact", "CRASHED", cutoff);
    insert("recent", "STOPPED", cutoff + 1);
    insert("managed", "STOPPED");
    managed = db.listSessions().filter(({ id }) => id === "managed");
    for (const status of ["STARTING", "RUNNING", "NEEDS_INPUT", "NEEDS_PERMISSION"] as const) {
      insert(status, status);
    }
    for (const sessionId of ["stopped", "recent"]) {
      db.insertEvent({ sessionId, source: "hook", type: "fixture", payload: {} });
    }

    start("60").tick();

    expect(
      db
        .listSessions()
        .map(({ id }) => id)
        .sort()
    ).toEqual([
      "NEEDS_INPUT",
      "NEEDS_PERMISSION",
      "RUNNING",
      "STARTING",
      "exact",
      "managed",
      "recent",
    ]);
    expect(db.getEventsBySessionId("stopped")).toHaveLength(0);
    expect(db.getEventsBySessionId("recent")).toHaveLength(1);
    expect(db.query("PRAGMA foreign_key_check")).toEqual([]);
  });

  test("retains sessions referenced by active workflow steps until the execution finishes", () => {
    const workflow = createWorkflowDb(db);
    workflow.createWorkflow({ id: "w", name: "fixture", definition: {} });
    for (const status of ["pending", "running", "completed"] as const) {
      insert(status, "STOPPED");
      workflow.createExecution({ id: status, workflowId: "w", status });
      workflow.createStep({
        executionId: status,
        stepName: "fixture",
        sessionId: status,
        status: "completed",
      });
    }
    const { tick } = start("1");
    tick();
    expect(db.getSession("pending")).toBeDefined();
    expect(db.getSession("running")).toBeDefined();
    expect(db.getSession("completed")).toBeUndefined();
    workflow.updateExecution("running", { status: "completed" });
    tick();
    expect(db.getSession("running")).toBeUndefined();
    expect(db.getSession("pending")).toBeDefined();
  });

  test("takes a single bounded batch per tick and processes oldest rows first", () => {
    insert("newest", "STOPPED");
    for (let i = 0; i < 25; i++) insert(`old-${i}`, "CRASHED", cutoff - 2);
    const { tick } = start("60");
    tick();
    expect(db.listSessions().map(({ id }) => id)).toEqual(["newest"]);
    tick();
    expect(db.listSessions()).toHaveLength(0);
  });

  test("skips busy ticks, contains errors and retries without logging the error contents", () => {
    insert("old", "STOPPED");
    const busy = mock(() => false)
      .mockReturnValueOnce(true)
      .mockImplementationOnce(() => {
        throw new Error("private fixture");
      });
    const { tick } = start("5", busy);
    const warning = spyOn(console, "warn").mockImplementation(() => {});
    try {
      tick();
      expect(db.getSession("old")).toBeDefined();
      expect(warning).not.toHaveBeenCalled();
      tick();
      expect(db.getSession("old")).toBeDefined();
      expect(warning).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(warning.mock.calls)).not.toContain("private");
      tick();
      expect(db.getSession("old")).toBeUndefined();
    } finally {
      warning.mockRestore();
    }
  });
});
