import { strict as assert } from "node:assert";
import { Database } from "../../packages/daemon/src/db/db";
import { createWorkflowDb } from "../../packages/daemon/src/db/workflowDb";

export async function verifyStartupRetention(
  dbPath: string,
  startAndStop: (hours?: string) => Promise<void>
) {
  const sessions = ["pending", "running", "completed"] as const;
  const db = new Database(dbPath);
  try {
    await db.init();
    const workflow = createWorkflowDb(db);
    workflow.createWorkflow({ id: "example", name: "example", definition: {} });
    for (const status of sessions) {
      db.createSession({ id: status, status: "STOPPED", provider: "codex", cwd: "/fixture" });
      db.insertEvent({ sessionId: status, type: "saved", source: "hook", payload: {} });
      workflow.createExecution({ id: status, workflowId: "example", status });
      workflow.createStep({
        executionId: status,
        stepName: "step",
        sessionId: status,
        status: "completed",
      });
    }
    db.db.query("UPDATE sessions SET updated_at = ?").run(Date.now() - 36 * 3_600_000);
  } finally {
    db.close();
  }

  // Each pass opens the same file after the previous daemon shut down cleanly.
  for (const hours of [undefined, "0", "48", "24"] as const) {
    const unfinished = new Database(dbPath);
    try {
      await unfinished.init();
      for (const status of ["pending", "running"] as const)
        createWorkflowDb(unfinished).updateExecution(status, { status });
    } finally {
      unfinished.close();
    }
    await startAndStop(hours);
    const stored = new Database(dbPath);
    try {
      await stored.init();
      const workflow = createWorkflowDb(stored);
      for (const status of sessions) {
        const retained = status !== "completed" || hours !== "24";
        assert.equal(
          Boolean(stored.getSession(status)),
          retained,
          `${hours ?? "no"} cutoff: ${status} session`
        );
        assert.equal(stored.getEventsBySessionId(status).length, retained ? 1 : 0);
        assert.equal(
          workflow.getExecution(status)?.status,
          status === "completed" ? "completed" : "failed"
        );
        const steps = workflow.getSteps(status);
        assert.equal(steps.length, 1);
        assert.equal(steps[0].sessionId ?? null, retained ? status : null);
      }
      assert.deepEqual(stored.query("PRAGMA foreign_key_check"), []);
    } finally {
      stored.close();
    }
  }
}
