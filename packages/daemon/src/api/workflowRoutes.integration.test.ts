import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { EventBus } from "@codepiper/core";
import { Database } from "../db/db";
import { SessionManager } from "../sessions/sessionManager";
import { createServer } from "./server";
import { clearActiveWorkflowRunnersForTests } from "./workflowRoutes";

describe("Workflow Routes Integration", () => {
  let socketPath: string;
  let server: Awaited<ReturnType<typeof createServer>>;
  let sessionManager: SessionManager;

  let db: Database;
  let eventBus: EventBus;

  beforeEach(async () => {
    clearActiveWorkflowRunnersForTests();

    socketPath = `/tmp/codepiper-test-workflow-${crypto.randomUUID()}.sock`;

    db = new Database(":memory:");
    await db.init();
    eventBus = new EventBus();

    sessionManager = new SessionManager(db, eventBus);
    sessionManager.createSession = async ({ provider, cwd }) => {
      const id = crypto.randomUUID();
      db.createSession({ id, provider, cwd, status: "RUNNING" });
      const session = db.getSession(id);
      if (!session) throw new Error("Missing workflow test session");
      return session;
    };
    sessionManager.stopSession = mock(async (id: string) => {
      db.updateSession(id, { status: "STOPPED" });
    });

    server = await createServer(socketPath, sessionManager, db, eventBus);
  });

  afterEach(async () => {
    clearActiveWorkflowRunnersForTests();
    await server.stop();
  });

  async function api(path: string, method = "GET", body?: object) {
    const response = await fetch(`http://localhost${path}`, {
      unix: socketPath,
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  test("full workflow lifecycle", async () => {
    const waiting = Promise.withResolvers<string>();
    const readEvents = db.getEventsBySessionId.bind(db);
    db.getEventsBySessionId = (id, options) => {
      if (options?.type === "FixtureDone") waiting.resolve(id);
      return readEvents(id, options);
    };

    const step = {
      name: "step1",
      type: "session",
      provider: "claude-code",
      cwd: "/tmp",
      wait: [{ type: "event", eventType: "FixtureDone" }],
    };
    const created = await api("/workflows", "POST", {
      id: "test-wf",
      name: "Test Workflow",
      description: "Integration test workflow",
      definition: { steps: [step] },
    });
    expect(created.status).toBe(201);
    expect(created.body.workflow.id).toBe("test-wf");

    const listed = await api("/workflows");
    expect(listed.status).toBe(200);
    expect(listed.body.workflows).toHaveLength(1);
    expect(listed.body.workflows[0].id).toBe("test-wf");

    const retrieved = await api("/workflows/test-wf");
    expect(retrieved.status).toBe(200);
    expect(retrieved.body.workflow.name).toBe("Test Workflow");

    const executed = await api("/workflows/test-wf/execute", "POST", {
      variables: { CWD: "/test" },
    });
    expect(executed.status).toBe(202);
    expect(executed.body.executionId).toBeDefined();
    const { executionId } = executed.body;
    const sessionId = await waiting.promise;

    const executions = await api("/workflows/test-wf/executions");
    expect(executions.status).toBe(200);
    expect(executions.body.executions).toHaveLength(1);
    expect(executions.body.executions[0].id).toBe(executionId);

    const running = await api(`/workflows/test-wf/executions/${executionId}`);
    expect(running.status).toBe(200);
    expect(running.body.execution.id).toBe(executionId);
    expect(running.body.execution.status).toBe("running");
    expect(running.body.steps).toHaveLength(1);
    expect(running.body.steps[0]).toMatchObject({ sessionId, status: "running" });

    const byId = await api(`/workflows/executions/${executionId}`);
    expect(byId.status).toBe(200);
    expect(byId.body.execution.id).toBe(executionId);

    const wrongWorkflow = await api(`/workflows/wrong-id/executions/${executionId}`);
    expect(wrongWorkflow.status).toBe(404);

    const cancelled = await api(`/workflows/executions/${executionId}/cancel`, "POST");
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.success).toBe(true);
    expect(cancelled.body.cancelMode).toBe("runner");
    expect(sessionManager.stopSession).toHaveBeenCalledTimes(1);
    expect(sessionManager.stopSession).toHaveBeenCalledWith(sessionId);
    expect(db.getSession(sessionId)?.status).toBe("STOPPED");

    const { body: verified } = await api(`/workflows/test-wf/executions/${executionId}`);
    expect(verified.execution.status).toBe("cancelled");
    expect(verified.steps[0]).toMatchObject({ sessionId, status: "skipped" });
    expect(verified.steps[0].startedAt).toBe(running.body.steps[0].startedAt);
    expect(verified.steps[0].completedAt).toBe(verified.execution.completedAt);

    const secondCancel = await api(`/workflows/test-wf/executions/${executionId}/cancel`, "POST");
    expect(secondCancel.status).toBe(400);
    expect(sessionManager.stopSession).toHaveBeenCalledTimes(1);

    for (const [status, ids] of [
      ["running", []],
      ["cancelled", [executionId]],
    ] as const) {
      const filtered = await api(`/workflows/test-wf/executions?status=${status}`);
      expect(filtered.status).toBe(200);
      expect(filtered.body.executions.map(({ id }: { id: string }) => id)).toEqual(ids);
    }

    expect((await api("/workflows/test-wf", "DELETE")).status).toBe(200);
    expect((await api("/workflows/test-wf")).status).toBe(404);
  });

  test("workflow with multiple executions", async () => {
    await api("/workflows", "POST", {
      id: "multi-exec-wf",
      name: "Multi Execution Workflow",
      definition: { steps: [{ name: "log-step", type: "log", message: "ready" }] },
    });

    const execIds: string[] = [];
    for (let i = 0; i < 3; i++) {
      const { body } = await api("/workflows/multi-exec-wf/execute", "POST", {});
      execIds.push(body.executionId);
    }

    const { body: listed } = await api("/workflows/multi-exec-wf/executions");
    expect(listed.executions).toHaveLength(3);

    const listedIds = listed.executions.map((e: any) => e.id);
    for (const id of execIds) {
      expect(listedIds).toContain(id);
    }
  });
});
