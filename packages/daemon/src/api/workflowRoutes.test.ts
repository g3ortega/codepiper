import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { EventBus } from "@codepiper/core";
import { Database } from "../db/db";
import { createWorkflowDb, type WorkflowDb } from "../db/workflowDb";
import { PolicyEngine } from "../sessions/policyEngine";
import type { RouteContext } from "./routes";
import {
  clearActiveWorkflowRunnersForTests,
  handleCancelExecution,
  handleCancelExecutionById,
  handleCreateWorkflow,
  handleDeleteWorkflow,
  handleExecuteWorkflow,
  handleGetExecution,
  handleGetExecutionById,
  handleGetWorkflow,
  handleListExecutions,
  handleListWorkflows,
  handleUpdateWorkflow,
  handleValidateWorkflow,
  registerActiveWorkflowRunnerForTests,
} from "./workflowRoutes";

/** The handlers take the ids as arguments, so every request can use the same address. */
const send = (body: object = {}, method = "POST") =>
  new Request("http://localhost/workflows", { method, body: JSON.stringify(body) });

describe("Workflow API Routes", () => {
  let db: Database;
  let workflowDb: WorkflowDb;
  let ctx: RouteContext;

  beforeEach(async () => {
    clearActiveWorkflowRunnersForTests();

    db = new Database(":memory:");
    await db.init();
    workflowDb = createWorkflowDb(db);

    ctx = {
      db,
      sessionManager: {} as any,
      eventBus: {} as any,
      policyEngine: {} as any,
    };
  });

  afterEach(() => {
    clearActiveWorkflowRunnersForTests();
    mock.restore();
    db.close();
  });

  describe("POST /workflows - Create workflow", () => {
    test("creates a new workflow", async () => {
      const step = { name: "step1", type: "session", provider: "claude-code", cwd: "/tmp" };
      const response = await handleCreateWorkflow(
        send({
          id: "wf-1",
          name: "Test Workflow",
          description: "A test workflow",
          definition: { steps: [step] },
        }),
        ctx
      );
      expect(response.status).toBe(201);

      const data = await response.json();
      expect(data.workflow).toBeDefined();
      expect(data.workflow.id).toBe("wf-1");
      expect(data.workflow.name).toBe("Test Workflow");
      expect(data.workflow.description).toBe("A test workflow");
    });

    test("creates workflow without description", async () => {
      const definition = { steps: [{ name: "log-step", type: "log", message: "hello" }] };
      const response = await handleCreateWorkflow(
        send({ id: "wf-2", name: "Minimal Workflow", definition }),
        ctx
      );
      expect(response.status).toBe(201);
      expect((await response.json()).workflow.description).toBeUndefined();
    });

    test("returns 409 when workflow id already exists", async () => {
      const definition = { steps: [{ name: "log-step", type: "log", message: "hello" }] };
      const body = { id: "wf-dup", name: "Duplicate Workflow", definition };
      expect((await handleCreateWorkflow(send(body), ctx)).status).toBe(201);

      const response = await handleCreateWorkflow(send(body), ctx);
      expect(response.status).toBe(409);
      expect((await response.json()).error).toContain("already exists");
    });

    test.each([
      ["Missing required field: id", { name: "Test", definition: {} }],
      ["Missing required field: name", { id: "wf-1", definition: {} }],
      ["Missing required field: definition", { id: "wf-1", name: "Test" }],
      [
        "Invalid workflow definition: expected object",
        { id: "wf-3", name: "Bad Workflow", definition: [] },
      ],
    ])("returns 400: %s", async (error, body) => {
      const response = await handleCreateWorkflow(send(body), ctx);
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe(error);
    });

    test("returns 422 for invalid workflow definition shape", async () => {
      const step = { name: "broken-session", type: "session", provider: "claude-code" };
      const response = await handleCreateWorkflow(
        send({ id: "wf-4", name: "Invalid Workflow", definition: { steps: [step] } }),
        ctx
      );
      expect(response.status).toBe(422);

      const data = await response.json();
      expect(data.error).toContain("validation");
      expect(Array.isArray(data.validationErrors)).toBe(true);
      expect(data.validationErrors.length).toBeGreaterThan(0);
    });

    test("refuses env and cwd on the workflow, but still reads and runs a saved one", async () => {
      const definition = {
        env: { CI: "1" },
        cwd: "/tmp",
        steps: [{ name: "note", type: "log", message: "hi" }],
      };
      const response = await handleCreateWorkflow(
        send({ id: "wf-new", name: "New", definition }),
        ctx
      );
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        validationErrors: [
          { message: "Set env on each session step, not on the workflow.", path: "env" },
          { message: "Set cwd on each session step, not on the workflow.", path: "cwd" },
        ],
      });

      workflowDb.createWorkflow({ id: "wf-old", name: "Old", definition });
      expect(await (await handleGetWorkflow(send(), ctx, "wf-old")).json()).toMatchObject({
        workflow: { definition },
      });
      expect((await handleExecuteWorkflow(send(), ctx, "wf-old")).status).toBe(202);
    });

    test("normalizes wait_for in submitted workflow definition", async () => {
      const step = {
        name: "parallel-step",
        type: "parallel",
        wait_for: "any",
        steps: [
          { name: "child-1", type: "log", message: "one" },
          { name: "child-2", type: "log", message: "two" },
        ],
      };
      const response = await handleCreateWorkflow(
        send({ id: "wf-5", name: "Normalized Workflow", definition: { steps: [step] } }),
        ctx
      );
      expect(response.status).toBe(201);
      expect((await response.json()).workflow.definition.steps[0].waitFor).toBe("any");
    });

    test("returns 400 if body is invalid JSON", async () => {
      const req = new Request("http://localhost/workflows", {
        method: "POST",
        body: "invalid json",
      });
      const response = await handleCreateWorkflow(req, ctx);
      expect(response.status).toBe(400);
      expect((await response.json()).error).toContain("JSON");
    });
  });

  describe("GET /workflows - List workflows", () => {
    test("returns empty array when no workflows", async () => {
      const response = await handleListWorkflows(send(), ctx);
      expect(response.status).toBe(200);
      expect((await response.json()).workflows).toEqual([]);
    });

    test("returns all workflows", async () => {
      workflowDb.createWorkflow({ id: "wf-1", name: "Workflow 1", definition: { steps: [] } });
      workflowDb.createWorkflow({ id: "wf-2", name: "Workflow 2", definition: { steps: [] } });

      const response = await handleListWorkflows(send(), ctx);
      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.workflows).toHaveLength(2);
      expect(data.workflows.map((w: any) => w.id).sort()).toEqual(["wf-1", "wf-2"]);
    });
  });

  describe("GET /workflows/:id - Get workflow", () => {
    test("returns workflow by id", async () => {
      workflowDb.createWorkflow({
        id: "wf-1",
        name: "Test Workflow",
        description: "A test",
        definition: { steps: [{ name: "step1" }] },
      });

      const response = await handleGetWorkflow(send(), ctx, "wf-1");
      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.workflow.id).toBe("wf-1");
      expect(data.workflow.name).toBe("Test Workflow");
      expect(data.workflow.definition).toEqual({ steps: [{ name: "step1" }] });
    });

    test("returns 404 if workflow not found", async () => {
      const response = await handleGetWorkflow(send(), ctx, "non-existent");
      expect(response.status).toBe(404);
      expect((await response.json()).error).toContain("not found");
    });
  });

  describe("DELETE /workflows/:id - Delete workflow", () => {
    test("deletes a workflow", async () => {
      workflowDb.createWorkflow({ id: "wf-del", name: "To Delete", definition: { steps: [] } });

      const response = await handleDeleteWorkflow(send(), ctx, "wf-del");
      expect(response.status).toBe(200);
      expect((await response.json()).success).toBe(true);
      expect(workflowDb.getWorkflow("wf-del")).toBeUndefined();
    });

    test("returns 404 if workflow not found", async () => {
      const response = await handleDeleteWorkflow(send(), ctx, "non-existent");
      expect(response.status).toBe(404);
      expect((await response.json()).error).toContain("not found");
    });
  });

  describe("editing a workflow", () => {
    const yaml = (text: string) => ({ source: { text, format: "yaml" } });
    const first = `# Runs before each release
name: Release notes
steps:
  - name: greet # keep this one first
    type: log
    message: Hello
`;

    test("keeps the text with its comments, and saves only over the revision that was read", async () => {
      const created = await handleCreateWorkflow(send({ id: "notes", ...yaml(first) }), ctx);
      expect(created.status).toBe(201);
      const { workflow } = await created.json();
      const { revision } = workflow;
      expect(workflow).toMatchObject({
        name: "Release notes",
        definition: { steps: [{ name: "greet", type: "log", message: "Hello" }] },
        ...yaml(first),
      });
      const repeated = await handleCreateWorkflow(send({ id: "notes", ...yaml(first) }), ctx);
      expect(repeated.status).toBe(409);
      expect((await repeated.json()).workflow).toMatchObject({ revision, ...yaml(first) });

      const second = first.replace("Hello", "Bye");
      const put = (body: object) => handleUpdateWorkflow(send(body, "PUT"), ctx, "notes");
      const saved = { revision: revision + 1, ...yaml(second) };
      const updated = await put({ revision, ...yaml(second) });
      expect((await updated.json()).workflow).toMatchObject(saved);
      const late = await put({ revision, ...yaml(first) });
      expect(late.status).toBe(409);
      expect((await late.json()).workflow).toMatchObject(saved);
      expect((await put(yaml(first))).status).toBe(400);
      const missing = send({ revision: 1, ...yaml(first) }, "PUT");
      expect((await handleUpdateWorkflow(missing, ctx, "gone")).status).toBe(404);
    });

    test("a run keeps the definition that it started with", async () => {
      const created = await handleCreateWorkflow(send({ id: "notes", ...yaml(first) }), ctx);
      const { revision } = (await created.json()).workflow;
      const started = await handleExecuteWorkflow(send(), ctx, "notes");
      const { executionId } = await started.json();
      const edit = { revision, ...yaml(first.replace("Hello", "Bye")) };
      const saved = await handleUpdateWorkflow(send(edit, "PUT"), ctx, "notes");
      expect(saved.status).toBe(200);
      const { execution } = await (
        await handleGetExecution(send(), ctx, "notes", executionId)
      ).json();
      expect(execution.definition.steps[0].message).toBe("Hello");
      const { executions } = await (await handleListExecutions(send(), ctx, "notes")).json();
      expect(executions[0].id).toBe(executionId);
      expect(executions[0].definition).toBeUndefined();
    });

    test("create, update and validate give the same errors, each with its line", async () => {
      const wrong = yaml(`name: Wrong
cwd: /tmp
steps:
  - name: early
    type: log
    message: \${steps.later.status}
  - name: choice
    type: if
    condition: "true"
    then:
      - name: later
        type: session
        provider: codex
        cwd: /tmp
        effort:
          - high
      - { name: no folder, type: session, provider: codex }
`);
      await handleCreateWorkflow(send({ id: "notes", ...yaml(first) }), ctx);
      const replies = await Promise.all([
        handleCreateWorkflow(send({ id: "wrong", ...wrong }), ctx),
        handleUpdateWorkflow(send({ revision: 1, ...wrong }, "PUT"), ctx, "notes"),
        handleValidateWorkflow(send(wrong), ctx),
      ]);
      expect(replies.map((reply) => reply.status)).toEqual([422, 422, 200]);
      const [create, update, validate] = await Promise.all(replies.map((reply) => reply.json()));
      const { validationErrors } = create;
      expect(update.validationErrors).toEqual(validationErrors);
      expect(validate).toEqual({ valid: false, validationErrors });
      const lines = validationErrors.map(({ path, line }: { path: string; line: number }) => [
        path,
        line,
      ]);
      expect(lines).toEqual([
        ["cwd", 2],
        ["steps.choice.then[0]", 11],
        ["steps.choice.then[1].cwd", 17],
        ["steps.early", 4],
      ]);
      expect(await (await handleValidateWorkflow(send(yaml(first)), ctx)).json()).toEqual({
        valid: true,
        validationErrors: [],
      });
    });

    test("text that cannot be read names its line and never fails the server", async () => {
      const check = async (text: string, format: string) => {
        const reply = await handleValidateWorkflow(send({ source: { text, format } }), ctx);
        return { status: reply.status, ...(await reply.json()) };
      };
      const [yamlError] = (await check("name: a\nsteps:\n  - name: [\n", "yaml")).validationErrors;
      expect(yamlError).toMatchObject({ message: expect.stringContaining("Check the YAML") });
      expect(yamlError.line).toBeGreaterThan(2);
      const [jsonError] = (await check('{\n  "name": "a",\n  "steps": [}\n', "json"))
        .validationErrors;
      expect(jsonError).toMatchObject({ line: 3 });
      const steps = '\t"steps": [\n\t\t{"name": "a", "type": "log"}\n\t]';
      expect(
        (await check(`{\n\t"name": "a",\n${steps}\n}`, "json")).validationErrors
      ).toMatchObject([{ path: "steps.a.message", line: 4 }]);
      const deep = `${"[".repeat(500)}${"]".repeat(500)}`;
      expect(await check(`{"name": "a", "extra": ${deep}, ${steps}}`, "json")).toMatchObject({
        status: 200,
        validationErrors: [{ path: "steps.a.message" }],
      });
      const bomb = `a: &a [${"x,".repeat(99)}]\nb: &b [${"*a,".repeat(99)}]\nsteps: [${"*b,".repeat(99)}]\n`;
      expect((await check(bomb, "yaml")).validationErrors[0].message).toContain("too large");
      for (const steps of ["[null]", "[{ name: a, type: if, condition: 1, then: [null] }]", "7"])
        expect(await check(`name: a\nsteps: ${steps}\n`, "yaml")).toMatchObject({
          status: 200,
          valid: false,
          validationErrors: [{ line: 2 }],
        });
      expect((await check("", "toml")).status).toBe(400);
    });
  });

  test("a deny rule on terminal_input stops a Codex step before its prompt is typed", async () => {
    const typed: string[] = [];
    const createSession = mock(async () => {
      const id = crypto.randomUUID();
      db.createSession({ id, provider: "codex", cwd: "/tmp", status: "RUNNING" });
      return db.getSession(id);
    });
    ctx = {
      ...ctx,
      eventBus: new EventBus(),
      policyEngine: new PolicyEngine({ defaultAction: "allow" }),
      sessionManager: {
        createSession,
        getSession: () => undefined,
        stopSession: async () => {},
        sendText: async (
          _: string,
          text: string,
          options: { beforeWrite?: () => Promise<void> }
        ) => {
          await options.beforeWrite?.();
          typed.push(text);
        },
      } as any,
    };
    db.createPolicy({
      id: "no-input",
      name: "No terminal input",
      enabled: true,
      priority: 1,
      rules: [{ id: "deny-input", action: "deny", tool: "terminal_input" }],
    });
    const step = { type: "session", provider: "codex", cwd: "/tmp", prompt: "Delete the logs" };
    const definition = {
      steps: [
        { name: "blocked", ...step },
        { name: "next", ...step },
      ],
    };
    workflowDb.createWorkflow({ id: "codex-step", name: "Codex step", definition });
    const { executionId } = await (await handleExecuteWorkflow(send(), ctx, "codex-step")).json();
    const read = async () =>
      (await handleGetExecution(send(), ctx, "codex-step", executionId)).json();
    let result = await read();
    for (let i = 0; i < 100 && result.execution.status !== "failed"; i++) {
      await Bun.sleep(20);
      result = await read();
    }
    expect(result.execution.status).toBe("failed");
    expect(result.steps).toMatchObject([
      { stepName: "blocked", status: "failed", errorMessage: expect.stringContaining("policy") },
    ]);
    expect(typed).toEqual([]);
    expect(createSession).toHaveBeenCalledTimes(1);
  });

  describe("POST /workflows/:id/execute - Execute workflow", () => {
    beforeEach(() => {
      const step = { name: "step1", type: "session", provider: "claude-code", cwd: "/tmp" };
      workflowDb.createWorkflow({
        id: "wf-exec",
        name: "Executable Workflow",
        definition: { steps: [step] },
      });
    });

    test("starts workflow execution", async () => {
      const response = await handleExecuteWorkflow(
        send({ variables: { CWD: "/test" } }),
        ctx,
        "wf-exec"
      );
      expect(response.status).toBe(202);

      const data = await response.json();
      expect(data.executionId).toBeDefined();
      expect(data.status).toBe("pending");
    });

    test("returns 404 if workflow not found", async () => {
      const response = await handleExecuteWorkflow(send(), ctx, "non-existent");
      expect(response.status).toBe(404);
      expect((await response.json()).error).toContain("not found");
    });

    test("returns 400 if body is invalid JSON", async () => {
      const req = new Request("http://localhost/workflows/wf-exec/execute", {
        method: "POST",
        body: "invalid json",
      });
      expect((await handleExecuteWorkflow(req, ctx, "wf-exec")).status).toBe(400);
    });

    test("returns 400 if variables is not an object", async () => {
      const response = await handleExecuteWorkflow(
        send({ variables: "not-an-object" }),
        ctx,
        "wf-exec"
      );
      expect(response.status).toBe(400);
      expect((await response.json()).error).toContain("variables");
    });
  });

  describe("GET /workflows/:id/executions - List executions", () => {
    beforeEach(() => {
      workflowDb.createWorkflow({
        id: "wf-list-exec",
        name: "Test Workflow",
        definition: { steps: [] },
      });
    });

    const add = (id: string, status: "completed" | "failed") =>
      workflowDb.createExecution({ id, workflowId: "wf-list-exec", status });
    const list = (query = "") =>
      handleListExecutions(
        new Request(`http://localhost/workflows/wf-list-exec/executions${query}`),
        ctx,
        "wf-list-exec"
      );

    test("returns empty array when no executions", async () => {
      const response = await list();
      expect(response.status).toBe(200);
      expect((await response.json()).executions).toEqual([]);
    });

    test("returns all executions for workflow", async () => {
      add("exec-1", "completed");
      add("exec-2", "failed");

      const response = await list();
      expect(response.status).toBe(200);
      expect((await response.json()).executions).toHaveLength(2);
    });

    test("filters executions by status", async () => {
      add("exec-1", "completed");
      add("exec-2", "failed");

      const response = await list("?status=completed");
      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.executions).toHaveLength(1);
      expect(data.executions[0].id).toBe("exec-1");
    });

    test("limits number of results", async () => {
      for (let i = 0; i < 10; i++) add(`exec-${i}`, "completed");

      const response = await list("?limit=5");
      expect(response.status).toBe(200);
      expect((await response.json()).executions).toHaveLength(5);
    });

    test.each([
      ["status", "unknown"],
      ["limit", "0"],
    ])("returns 422 for an invalid %s query parameter", async (name, value) => {
      const response = await list(`?${name}=${value}`);
      expect(response.status).toBe(422);
      expect((await response.json()).error).toContain(`Invalid ${name} query parameter`);
    });
  });

  describe("GET /workflows/:id/executions/:execId - Get execution", () => {
    beforeEach(() => {
      workflowDb.createWorkflow({
        id: "wf-get-exec",
        name: "Test Workflow",
        definition: { steps: [] },
      });
      workflowDb.createExecution({
        id: "exec-get",
        workflowId: "wf-get-exec",
        status: "running",
        context: { var1: "value1" },
      });
    });

    test("returns execution with steps", async () => {
      workflowDb.createStep({ executionId: "exec-get", stepName: "step1", status: "completed" });
      workflowDb.createStep({ executionId: "exec-get", stepName: "step2", status: "running" });

      const response = await handleGetExecution(send(), ctx, "wf-get-exec", "exec-get");
      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.execution.id).toBe("exec-get");
      expect(data.execution.status).toBe("running");
      expect(data.execution.context).toEqual({ var1: "value1" });
      expect(data.steps).toHaveLength(2);
      expect(data.steps.map((s: any) => s.stepName)).toEqual(["step1", "step2"]);
    });

    test("returns 404 if execution not found", async () => {
      const response = await handleGetExecution(send(), ctx, "wf-get-exec", "non-existent");
      expect(response.status).toBe(404);
      expect((await response.json()).error).toContain("not found");
    });

    test("returns 404 when execution does not belong to workflow", async () => {
      workflowDb.createWorkflow({
        id: "wf-other",
        name: "Other Workflow",
        definition: { steps: [] },
      });
      workflowDb.createExecution({ id: "exec-other", workflowId: "wf-other", status: "running" });

      const response = await handleGetExecution(send(), ctx, "wf-get-exec", "exec-other");
      expect(response.status).toBe(404);
      expect((await response.json()).error).toContain("not found");
    });

    test("supports execution lookup without workflow ID", async () => {
      const response = await handleGetExecutionById(send(), ctx, "exec-get");
      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.execution.id).toBe("exec-get");
      expect(data.execution.workflowId).toBe("wf-get-exec");
    });
  });

  describe("POST /workflows/:id/executions/:execId/cancel - Cancel execution", () => {
    beforeEach(() => {
      workflowDb.createWorkflow({
        id: "wf-cancel",
        name: "Test Workflow",
        definition: { steps: [] },
      });
      workflowDb.createExecution({
        id: "exec-cancel",
        workflowId: "wf-cancel",
        status: "running",
      });
    });

    test("cancels a running execution", async () => {
      const response = await handleCancelExecution(send(), ctx, "wf-cancel", "exec-cancel");
      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.cancelMode).toBe("fallback");
      expect(workflowDb.getExecution("exec-cancel")?.status).toBe("cancelled");
    });

    test("uses active runner cancellation when available", async () => {
      const cancel = mock(async (executionId: string) => {
        workflowDb.updateExecution(executionId, {
          status: "cancelled",
          completedAt: new Date(),
        });
      });
      registerActiveWorkflowRunnerForTests("exec-cancel", { cancel } as any);

      const response = await handleCancelExecution(send(), ctx, "wf-cancel", "exec-cancel");
      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.cancelMode).toBe("runner");
      expect(cancel).toHaveBeenCalledWith("exec-cancel");
      expect(workflowDb.getExecution("exec-cancel")?.status).toBe("cancelled");
    });

    test("returns 500 and leaves the run active when runner cancel fails", async () => {
      const cancel = mock(async () => {
        throw new Error("runner cancel failed");
      });
      registerActiveWorkflowRunnerForTests("exec-cancel", { cancel } as any);

      const response = await handleCancelExecution(send(), ctx, "wf-cancel", "exec-cancel");
      expect(response.status).toBe(500);
      expect((await response.json()).error).toContain("Failed to cancel active workflow execution");
      expect(workflowDb.getExecution("exec-cancel")?.status).toBe("running");
    });

    test("returns 404 if execution not found", async () => {
      const response = await handleCancelExecution(send(), ctx, "wf-cancel", "non-existent");
      expect(response.status).toBe(404);
      expect((await response.json()).error).toContain("not found");
    });

    test("returns 404 when execution does not belong to workflow", async () => {
      workflowDb.createWorkflow({
        id: "wf-other-cancel",
        name: "Other Cancel Workflow",
        definition: { steps: [] },
      });
      workflowDb.createExecution({
        id: "exec-other-cancel",
        workflowId: "wf-other-cancel",
        status: "running",
      });

      const response = await handleCancelExecution(send(), ctx, "wf-cancel", "exec-other-cancel");
      expect(response.status).toBe(404);
      expect((await response.json()).error).toContain("not found");
    });

    test("supports execution cancel without workflow ID", async () => {
      const response = await handleCancelExecutionById(send(), ctx, "exec-cancel");
      expect(response.status).toBe(200);

      const data = await response.json();
      expect(data.success).toBe(true);
      expect(data.cancelMode).toBe("fallback");
    });

    test("returns 400 if execution already completed", async () => {
      workflowDb.createExecution({
        id: "exec-completed",
        workflowId: "wf-cancel",
        status: "completed",
      });

      const response = await handleCancelExecution(send(), ctx, "wf-cancel", "exec-completed");
      expect(response.status).toBe(400);
      expect((await response.json()).error).toContain("Cannot cancel");
    });
  });
});
