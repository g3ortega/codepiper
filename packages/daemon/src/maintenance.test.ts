import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { SessionHandle, SessionStatus } from "@codepiper/core";
import { Database } from "./db/db";
import { createWorkflowDb } from "./db/workflowDb";
import { SESSION_RETENTION_MS, startSessionCleanup } from "./maintenance";

describe("scheduled session cleanup", () => {
  let db: Database;
  let managed: SessionHandle[];
  const now = 1_800_000_000_000;
  const cutoff = now - 24 * 60 * 60 * 1000;

  beforeEach(async () => {
    db = new Database(":memory:");
    await db.init();
    managed = [];
  });

  afterEach(() => db.close());

  function insert(id: string, status: SessionStatus, updatedAt = cutoff - 1) {
    db.createSession({ id, status, provider: "codex", cwd: "/fixture" });
    db.db.query("UPDATE sessions SET updated_at = ? WHERE id = ?").run(updatedAt, id);
  }

  function start(intervalMinutes: string | undefined, hasPendingRequests = () => false) {
    const cancel = mock(() => {});
    const schedule = mock((_tick: () => void, _ms: number) => cancel);
    const stop = startSessionCleanup(
      { db, sessionManager: { listSessions: () => managed }, intervalMinutes, hasPendingRequests },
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
        sessionManager: { listSessions: () => managed },
        intervalMinutes: "60",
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
    expect(SESSION_RETENTION_MS).toBe(86_400_000);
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
