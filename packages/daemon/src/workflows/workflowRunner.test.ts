import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { getEventListeners } from "node:events";
import type { SessionHandle } from "@codepiper/core";
import { Database } from "../db/db";
import { createWorkflowDb } from "../db/workflowDb";
import type { CreateSessionOptions, SessionManager } from "../sessions/sessionManager";
import { ResultExtractor } from "./resultExtractor";
import { WaitConditionPoller } from "./waitConditionPoller";
import { WorkflowRunner } from "./workflowRunner";
import type { SessionStep, WorkflowDefinition, WorkflowStep } from "./workflowTypes";

class MockSessionManager {
  private sessions = new Map<string, SessionHandle>();
  private db: Database;
  readonly launches: CreateSessionOptions[] = [];
  readonly sentTexts: Array<{ sessionId: string; text: string }> = [];

  constructor(db: Database) {
    this.db = db;
  }

  async createSession(options: CreateSessionOptions): Promise<SessionHandle> {
    this.launches.push(options);
    const sessionId = crypto.randomUUID();
    const handle: SessionHandle = {
      id: sessionId,
      provider: options.provider,
      cwd: options.cwd,
      status: "RUNNING",
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    this.sessions.set(sessionId, handle);

    this.db.createSession({
      id: sessionId,
      provider: options.provider,
      cwd: options.cwd,
      status: "RUNNING",
    });

    return handle;
  }

  getSession(sessionId: string): SessionHandle | undefined {
    return this.sessions.get(sessionId);
  }

  async sendText(sessionId: string, text: string): Promise<void> {
    this.sentTexts.push({ sessionId, text });
  }

  async sendKeys(sessionId: string, keys: string[]): Promise<void> {
    // Mock implementation
  }

  async stopSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.status = "STOPPED";
    }
  }
}

describe("WorkflowRunner", () => {
  let db: Database;
  let sessionManager: MockSessionManager;
  let runner: WorkflowRunner;

  const session: SessionStep = {
    name: "work",
    type: "session",
    provider: "claude-code",
    cwd: "/tmp",
    wait: [{ type: "stop" }],
  };

  function createWorkflowInDb(workflow: WorkflowDefinition): void {
    const workflowDb = createWorkflowDb(db);
    workflowDb.createWorkflow({
      id: workflow.name,
      name: workflow.name,
      description: workflow.description,
      definition: workflow,
    });
  }

  beforeEach(async () => {
    db = new Database(":memory:");
    await db.init();
    sessionManager = new MockSessionManager(db);
    runner = new WorkflowRunner({
      sessionManager: sessionManager as unknown as SessionManager,
      database: db,
    });
  });

  afterEach(async () => {
    for (const execution of Array.from(runner.executions.values(), (run) => run.execution)) {
      if (execution.status === "running") await runner.cancel(execution.id);
    }
    db.close();
  });

  /** Saves a workflow with these steps and starts it. */
  async function start(steps: WorkflowStep[], variables?: Record<string, unknown>) {
    const workflow = { name: crypto.randomUUID(), steps };
    createWorkflowInDb(workflow);
    return runner.start(workflow, undefined, variables);
  }

  async function finish(id: string) {
    await runner.waitForCompletion(id, 4000);
    return runner.getExecution(id);
  }

  const run = async (steps: WorkflowStep[], variables?: Record<string, unknown>) =>
    finish(await start(steps, variables));

  /** The IDs of the sessions, after the runner had its turn to open them. */
  async function openSessions() {
    await Bun.sleep(0);
    return db.listSessions().map(({ id }) => id);
  }

  const sendStop = (sessionId: string) =>
    db.insertEvent({ sessionId, source: "hook", type: "Stop", payload: {} });

  function reply(sessionId: string, content: string) {
    db.insertEvent({
      sessionId,
      source: "transcript",
      type: "AssistantMessage",
      payload: { content },
    });
    sendStop(sessionId);
  }

  describe("workflow execution", () => {
    test("prevents a saved workflow from launching an interactive-only provider", async () => {
      const execution = await run([
        { ...session, provider: "opencode", prompt: "test", wait: undefined },
      ]);

      expect(execution?.status).toBe("failed");
      expect(execution?.error).toContain("interactive");
      expect(db.listSessions()).toHaveLength(0);
      expect(sessionManager.sentTexts).toHaveLength(0);
    });

    test("passes explicit model and effort to each workflow session", async () => {
      const execution = await run([
        { ...session, name: "audit", model: "sonnet", effort: "high", wait: undefined },
        { ...session, name: "verify", provider: "codex", model: "team/private", wait: undefined },
      ]);

      expect(sessionManager.launches).toMatchObject([
        { provider: "claude-code", model: "sonnet", effort: "high", requireApiKey: true },
        { provider: "codex", model: "team/private" },
      ]);
      expect(execution?.status).toBe("completed");
    });

    test("should execute simple sequential workflow", async () => {
      const id = await start([{ ...session, prompt: "test prompt" }]);
      const [sessionId] = await openSessions();
      expect(sessionManager.launches[0]).toMatchObject({ billingMode: "api", requireApiKey: true });

      sendStop(sessionId);
      expect((await finish(id))?.status).toBe("completed");
    });

    test("should handle workflow with no steps", async () => {
      expect((await run([]))?.status).toBe("completed");
    });

    test("should track step status during execution", async () => {
      const id = await start([{ ...session, wait: [{ type: "stop", timeout: 500 }] }]);

      expect(runner.getExecution(id)?.stepResults.get("work")?.status).toBe("running");
    });
  });

  describe("wait conditions", () => {
    test("should wait for idle_prompt", async () => {
      const id = await start([{ ...session, wait: [{ type: "idle_prompt" }] }]);
      const [sessionId] = await openSessions();

      db.insertEvent({
        sessionId,
        source: "hook",
        type: "Notification",
        payload: { notification_type: "idle_prompt" },
      });
      expect((await finish(id))?.status).toBe("completed");
    });

    test.each([undefined, "fail"] as const)("a timeout fails with onError %p", async (onError) => {
      const execution = await run([
        { ...session, wait: [{ type: "stop", timeout: 200 }], onError },
      ]);

      expect(execution?.status).toBe("failed");
      expect(execution?.error).toMatch(/timeout/i);
    });
  });

  describe("result extraction", () => {
    test("stops before the next session when a required result is absent", async () => {
      const execution = await run([
        {
          ...session,
          name: "check",
          wait: undefined,
          extract: { summary: { type: "regex", pattern: "RESULT: (.+)", required: true } },
        },
        { ...session, name: "fix", wait: undefined, prompt: "Fix this: ${steps.check.summary}" },
      ]);

      expect(execution?.status).toBe("failed");
      expect(execution?.error).toContain("summary");
      expect(sessionManager.launches).toHaveLength(1);
      expect(sessionManager.sentTexts).toHaveLength(0);
    });

    test("should keep a regex result in the step and in the context", async () => {
      const id = await start([
        { ...session, extract: { filename: { type: "regex", pattern: "Created: (.+)" } } },
      ]);
      const [sessionId] = await openSessions();

      reply(sessionId, "Created: test.ts");
      const execution = await finish(id);
      expect(execution?.stepResults.get("work")?.extractedData?.filename).toBe("test.ts");
      expect(execution?.context.steps?.work?.filename).toBe("test.ts");
    });
  });

  describe("context and variable substitution", () => {
    test("should substitute variables in prompts", async () => {
      const id = await start(
        [
          {
            ...session,
            prompt: "Process file: ${filename}",
            wait: [{ type: "stop", timeout: 500 }],
          },
        ],
        { filename: "test.ts" }
      );

      // The prompt should be substituted (verify through context)
      expect(runner.getExecution(id)?.context.filename).toBe("test.ts");
    });

    test("should substitute extracted values into later step prompts", async () => {
      const id = await start([
        { ...session, extract: { summary: { type: "regex", pattern: "Summary: (.+)" } } },
        { ...session, name: "next", wait: undefined, prompt: "Use summary: ${steps.work.summary}" },
      ]);
      const [sessionId] = await openSessions();

      reply(sessionId, "Summary: alpha");
      expect((await finish(id))?.status).toBe("completed");
      expect(sessionManager.sentTexts.some((entry) => entry.text === "Use summary: alpha")).toBe(
        true
      );
    });
  });

  describe("advanced step types", () => {
    test("should execute conditional branches based on evaluated conditions", async () => {
      const id = await start([
        {
          ...session,
          name: "run-tests",
          extract: { failures: { type: "regex", pattern: "Failures: (\\d+)" } },
        },
        {
          name: "check-results",
          type: "if",
          condition: "${steps.run-tests.failures} > 0",
          then: [{ name: "needs-fixes", type: "log", message: "Fixes required" }],
          else: [{ name: "already-clean", type: "log", message: "No fixes needed" }],
        },
      ]);
      const [sessionId] = await openSessions();

      reply(sessionId, "Failures: 2");
      const execution = await finish(id);
      expect(execution?.status).toBe("completed");
      expect(execution?.stepResults.get("check-results")?.status).toBe("completed");
      expect(execution?.stepResults.get("needs-fixes")?.status).toBe("completed");
      expect(execution?.stepResults.get("already-clean")).toBeUndefined();
    });

    test("should execute parallel steps and expose branch context for later steps", async () => {
      const extract = { value: { type: "regex", pattern: "Value: (.+)" } } as const;
      const id = await start([
        {
          name: "fanout",
          type: "parallel",
          waitFor: "all",
          steps: [
            { ...session, name: "child-a", extract },
            { ...session, name: "child-b", extract },
          ],
        },
        {
          ...session,
          name: "synthesize",
          wait: undefined,
          prompt: "Combine ${steps.child-a.value} and ${steps.child-b.value}",
        },
      ]);
      const [first, second] = await openSessions();

      reply(first, "Value: alpha");
      reply(second, "Value: beta");
      const execution = await finish(id);
      expect(execution?.status).toBe("completed");
      expect(execution?.stepResults.get("fanout")?.status).toBe("completed");
      expect(execution?.stepResults.get("child-a")?.status).toBe("completed");
      expect(execution?.stepResults.get("child-b")?.status).toBe("completed");

      const childA = execution?.context.steps?.["child-a"]?.value;
      const childB = execution?.context.steps?.["child-b"]?.value;
      expect(childA).toBeDefined();
      expect(childB).toBeDefined();
      expect(
        sessionManager.sentTexts.some((entry) => entry.text === `Combine ${childA} and ${childB}`)
      ).toBe(true);
    });

    test("waitFor=any should continue after first successful branch", async () => {
      const id = await start([
        {
          name: "fanout-any",
          type: "parallel",
          waitFor: "any",
          steps: [
            { ...session, name: "fast-branch", wait: undefined },
            { ...session, name: "slow-branch", wait: [{ type: "timeout", timeout: 400 }] },
          ],
        },
        { name: "after-any", type: "log", message: "continued" },
      ]);
      const startedAt = Date.now();
      const execution = await finish(id);
      const elapsedMs = Date.now() - startedAt;

      expect(execution?.status).toBe("completed");
      expect(execution?.stepResults.get("fanout-any")?.status).toBe("completed");
      expect(execution?.stepResults.get("after-any")?.status).toBe("completed");
      expect(elapsedMs).toBeLessThan(350);

      // Allow detached branches to settle before DB teardown.
      await new Promise((resolve) => setTimeout(resolve, 500));
    });

    test("waitFor=none should not block workflow progression", async () => {
      const id = await start([
        {
          name: "fanout-none",
          type: "parallel",
          waitFor: "none",
          steps: [
            { name: "instant-branch", type: "log", message: "started" },
            { ...session, name: "background-branch", wait: [{ type: "timeout", timeout: 400 }] },
          ],
        },
        { name: "after-none", type: "log", message: "continued" },
      ]);
      const startedAt = Date.now();
      const execution = await finish(id);
      const elapsedMs = Date.now() - startedAt;

      expect(execution?.status).toBe("completed");
      expect(execution?.stepResults.get("fanout-none")?.status).toBe("completed");
      expect(execution?.stepResults.get("after-none")?.status).toBe("completed");
      expect(elapsedMs).toBeLessThan(300);

      // Allow detached branches to settle before DB teardown.
      await new Promise((resolve) => setTimeout(resolve, 500));
    });

    test("should execute foreach step for each item", async () => {
      const execution = await run(
        [
          {
            name: "process-files",
            type: "foreach",
            items: "${files}",
            step: { name: "process-file", type: "log", message: "Processing ${item}" },
          },
        ],
        { files: ["a.ts", "b.ts"] }
      );

      expect(execution?.status).toBe("completed");
      expect(execution?.stepResults.get("process-files")?.status).toBe("completed");
      expect(execution?.stepResults.get("process-file[0]")?.status).toBe("completed");
      expect(execution?.stepResults.get("process-file[1]")?.status).toBe("completed");
      expect(execution?.context.steps?.["process-files"]?.results).toEqual(["a.ts", "b.ts"]);
    });
  });

  describe("error handling", () => {
    test("should continue on error when onError=continue", async () => {
      const execution = await run([
        { ...session, wait: [{ type: "stop", timeout: 100 }], onError: "continue" },
        { ...session, name: "next", wait: [{ type: "stop", timeout: 100 }] },
      ]);

      expect(execution?.stepResults.size).toBe(2);
      expect(execution?.stepResults.get("work")?.status).toBe("failed");
      expect(execution?.stepResults.get("next")?.status).toBe("failed"); // Also failed due to timeout
    });

    test("should retry failed step and complete when a later attempt succeeds", async () => {
      const create = sessionManager.createSession.bind(sessionManager);
      let createAttempts = 0;
      sessionManager.createSession = async (options: CreateSessionOptions) => {
        createAttempts++;
        if (createAttempts === 1) throw new Error("Transient session creation failure");
        const handle = await create(options);
        setTimeout(() => sendStop(handle.id), 300); // while the second attempt waits
        return handle;
      };

      const id = await start([
        { ...session, onError: "retry", retry: { maxAttempts: 2, delay: 10 } },
      ]);
      expect((await finish(id))?.status).toBe("completed");
      expect(createAttempts).toBe(2);

      const steps = createWorkflowDb(db).getSteps(id);
      expect(steps).toHaveLength(2);
      expect(steps[0].status).toBe("failed");
      expect(steps[1].status).toBe("completed");
    });

    test("a retry closes the terminal of the failed attempt and leaves the last one open", async () => {
      const id = await start([
        {
          ...session,
          wait: [{ type: "stop", timeout: 20 }],
          onError: "retry",
          retry: { maxAttempts: 3, delay: 0 },
        },
      ]);
      expect((await finish(id))?.status).toBe("failed");
      const attempts = createWorkflowDb(db).getSteps(id);
      expect(
        attempts.map((step) => sessionManager.getSession(step.sessionId ?? "")?.status)
      ).toEqual(["STOPPED", "STOPPED", "RUNNING"]);
    });

    test("a forgotten variable stops the step before a paid conversation opens", async () => {
      for (const [name, change] of [
        ["prompt", { prompt: "Review ${FEATURE}" }],
        ["cwd", { cwd: "/work/${FEATURE}" }],
      ] as const) {
        const execution = await run([{ ...session, wait: undefined, ...change }]);
        expect(execution?.error).toContain(`Unresolved variable in ${name}: \${FEATURE}`);
      }
      expect(sessionManager.launches).toHaveLength(0);
    });

    test("a condition can compare text that itself contains a variable name", async () => {
      const execution = await run(
        [
          {
            name: "check",
            type: "if",
            condition: "none != ${finding}",
            then: [{ name: "fix", type: "log", message: "fix" }],
          },
        ],
        { finding: "`${name}` is not escaped" }
      );
      expect(execution?.stepResults.get("fix")?.status).toBe("completed");
    });

    test("should fail after max retry attempts are exhausted", async () => {
      let createAttempts = 0;
      sessionManager.createSession = async (_options: CreateSessionOptions) => {
        createAttempts++;
        throw new Error("Permanent session creation failure");
      };

      const id = await start([
        { ...session, wait: undefined, onError: "retry", retry: { maxAttempts: 3, delay: 0 } },
      ]);
      const execution = await finish(id);
      expect(execution?.status).toBe("failed");
      expect(execution?.error).toContain("failed after 3 attempt(s)");
      expect(createAttempts).toBe(3);

      const steps = createWorkflowDb(db).getSteps(id);
      expect(steps).toHaveLength(3);
      expect(steps.every((s) => s.status === "failed")).toBe(true);
    });
  });

  test("keeps the finished runs of a workflow", async () => {
    const workflow = { name: "twice", steps: [] };
    createWorkflowInDb(workflow);
    const ids = [await runner.start(workflow), await runner.start(workflow)];
    expect([...runner.executions.keys()]).toEqual(ids);
  });

  test("should return undefined for non-existent execution", () => {
    expect(runner.getExecution("non-existent")).toBeUndefined();
  });

  describe("cancellation", () => {
    function expectCancelled(id: string) {
      const execution = runner.getExecution(id);
      expect(execution?.status).toBe("cancelled");
      expect(execution?.completedAt).toBeInstanceOf(Date);
      expect(execution?.error).toBeUndefined();
      expect(createWorkflowDb(db).getExecution(id)).toMatchObject({
        status: "cancelled",
        completedAt: execution?.completedAt,
      });
      expect(createWorkflowDb(db).getSteps(id, { status: "running" })).toHaveLength(0);
    }

    test("cancels a wait without a deadline and leaves other executions alone", async () => {
      const workflow = { name: "independent", steps: [session] };
      createWorkflowInDb(workflow);
      const first = await runner.start(workflow);
      const second = await runner.start(workflow);
      await Bun.sleep(0);
      const firstId = runner.getExecution(first)?.stepResults.get("work")?.sessionId;
      const secondId = runner.getExecution(second)?.stepResults.get("work")?.sessionId;
      if (!(firstId && secondId)) throw new Error("Missing test sessions");
      await runner.cancel(first);
      sendStop(secondId);
      await runner.waitForCompletion(second, 1000);
      expectCancelled(first);
      expect(runner.getExecution(first)?.stepResults.get("work")?.status).toBe("skipped");
      expect(sessionManager.getSession(firstId)?.status).toBe("STOPPED");
      expect(sessionManager.getSession(secondId)?.status).toBe("RUNNING");
      expect(runner.getExecution(second)?.status).toBe("completed");
      await expect(runner.cancel(first)).rejects.toThrow(/not running/);
    });

    test("stops a late session without sending a prompt or restarting the final step", async () => {
      const release = Promise.withResolvers<void>();
      const stopped = Promise.withResolvers<string>();
      const create = sessionManager.createSession.bind(sessionManager);
      sessionManager.createSession = async (options) => {
        await release.promise;
        return create(options);
      };
      sessionManager.stopSession = mock(async (id: string) => stopped.resolve(id));
      const id = await start([{ ...session, prompt: "never sent", wait: undefined }]);
      await runner.cancel(id);
      expectCancelled(id);
      release.resolve();
      expect(await stopped.promise).toBe(db.listSessions()[0]?.id);
      await Bun.sleep(0);
      expectCancelled(id);
      expect(sessionManager.sentTexts).toHaveLength(0);
      expect(sessionManager.stopSession).toHaveBeenCalledTimes(1);
      expect(runner.getExecution(id)?.stepResults.get("work")?.status).toBe("skipped");
    }, 2000);

    test("does not submit or continue a cancelled prompt", async () => {
      const sending = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      sessionManager.sendText = async () => {
        sending.resolve();
        await release.promise;
      };
      sessionManager.sendKeys = mock(async () => {});
      const id = await start([
        { ...session, prompt: "draft", onError: "continue", wait: undefined },
        { type: "log", name: "after", message: "unreachable" },
      ]);
      await sending.promise;
      await runner.cancel(id);
      release.resolve();
      await Bun.sleep(0);
      expectCancelled(id);
      expect(sessionManager.sendKeys).not.toHaveBeenCalled();
      expect(runner.getExecution(id)?.stepResults.has("after")).toBe(false);
    });

    test("cancellation wins while the final completed step is returning", async () => {
      const workflow: WorkflowDefinition = {
        name: "last",
        steps: [{ type: "log", name: "last", message: "done" }],
      };
      createWorkflowInDb(workflow);
      const id = await runner.start(workflow);
      expect(runner.getExecution(id)?.stepResults.get("last")?.status).toBe("completed");
      await runner.cancel(id);
      await Bun.sleep(0);
      expectCancelled(id);
      expect(createWorkflowDb(db).getSteps(id)[0]?.status).toBe("completed");
    });

    test("discards extraction results that arrive after cancellation", async () => {
      const extracting = Promise.withResolvers<void>();
      const release = Promise.withResolvers<string>();
      const extract = spyOn(ResultExtractor.prototype, "extractAll").mockImplementation(
        async () => {
          extracting.resolve();
          return { value: await release.promise };
        }
      );
      try {
        const id = await start([
          { ...session, wait: undefined, extract: { value: { type: "regex", pattern: "." } } },
        ]);
        await extracting.promise;
        await runner.cancel(id);
        release.resolve("late");
        await Bun.sleep(0);
        expectCancelled(id);
        expect(runner.getExecution(id)?.context).toEqual({});
        expect(createWorkflowDb(db).getSteps(id)[0]?.result).toBeUndefined();
      } finally {
        release.resolve("late");
        extract.mockRestore();
      }
    });

    test("rolls back a failed cancellation and lets the caller try again", async () => {
      const id = await start([session]);
      const workflowDb = createWorkflowDb(db);
      db.db.exec(`
        CREATE TEMP TRIGGER fail_cancel BEFORE UPDATE ON workflow_steps
        WHEN NEW.status = 'skipped' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;
      `);
      try {
        await expect(runner.cancel(id)).rejects.toThrow("fixture failure");
        expect(runner.getExecution(id)?.status).toBe("running");
        expect(workflowDb.getExecution(id)?.status).toBe("running");
        expect(workflowDb.getSteps(id)[0]?.status).toBe("running");
      } finally {
        db.db.exec("DROP TRIGGER fail_cancel");
      }
      await runner.cancel(id);
      expectCancelled(id);
    });

    test("interrupts nested waits and retry delays without starting more work", async () => {
      const wait = spyOn(WaitConditionPoller.prototype, "wait");
      sessionManager.sendText = async () => {
        throw new Error("Retry later");
      };
      try {
        const id = await start([
          {
            type: "parallel",
            name: "branches",
            waitFor: "all",
            steps: [
              {
                type: "if",
                name: "condition",
                condition: "true",
                then: [
                  {
                    type: "foreach",
                    name: "items",
                    items: "one,two",
                    step: { ...session, onError: "continue" },
                  },
                  { type: "log", name: "later", message: "unreachable" },
                ],
              },
              {
                ...session,
                name: "retry",
                prompt: "try",
                onError: "retry",
                retry: { maxAttempts: 3, delay: 60_000 },
              },
            ],
          },
        ]);
        await Bun.sleep(0);
        const signal = wait.mock.calls[0]?.[2];
        if (!signal) throw new Error("Missing cancellation signal");
        expect(getEventListeners(signal, "abort")).toHaveLength(2);
        await runner.cancel(id);
        await Bun.sleep(0);
        expectCancelled(id);
        expect(getEventListeners(signal, "abort")).toHaveLength(0);
        expect(sessionManager.launches).toHaveLength(2);
        for (const handle of db.listSessions()) {
          expect(sessionManager.getSession(handle.id)?.status).toBe("STOPPED");
        }
        const execution = runner.getExecution(id);
        expect(execution?.context.steps).toBeUndefined();
        expect(execution?.stepResults.has("work[1]")).toBe(false);
        expect(execution?.stepResults.has("later")).toBe(false);
        expect(execution?.stepResults.get("retry")?.status).toBe("failed");
        for (const name of ["branches", "condition", "items", "work[0]"]) {
          expect(execution?.stepResults.get(name)?.status).toBe("skipped");
        }
      } finally {
        wait.mockRestore();
      }
    });

    test.each(["any", "none"] as const)(
      "stops detached sessions with repeated step names under waitFor=%s",
      async (waitFor) => {
        const stop = spyOn(sessionManager, "stopSession");
        const id = await start([
          {
            type: "foreach",
            name: "files",
            items: "a,b",
            step: {
              type: "parallel",
              name: "launch",
              waitFor,
              steps: [session, { ...session, name: "ready", wait: undefined }],
            },
          },
          { ...session, name: "foreground" },
        ]);
        await Bun.sleep(0);
        expect(sessionManager.launches).toHaveLength(5);
        await runner.cancel(id);
        await Bun.sleep(0);
        expectCancelled(id);
        expect(stop).toHaveBeenCalledTimes(3);
        const workflowDb = createWorkflowDb(db);
        const skipped = workflowDb.getSteps(id, { status: "skipped" });
        expect(skipped.map((step) => step.stepName)).toEqual(["work", "work", "foreground"]);
        for (const { sessionId } of skipped) expect(stop).toHaveBeenCalledWith(sessionId);
        for (const { sessionId } of workflowDb.getSteps(id, { status: "completed" })) {
          if (sessionId) expect(stop).not.toHaveBeenCalledWith(sessionId);
        }
      }
    );

    test("a stalled or rejected stop does not block sibling cleanup or cancellation", async () => {
      const release = Promise.withResolvers<void>();
      const stop = mock(async (id: string) => {
        if (id === first) await release.promise;
        else throw new Error("Already gone");
      });
      sessionManager.stopSession = stop;
      const id = await start([
        {
          type: "parallel",
          name: "both",
          waitFor: "all",
          steps: [session, { ...session, name: "sibling" }],
        },
      ]);
      const first = runner.getExecution(id)?.stepResults.get("work")?.sessionId;
      expect(first).toBeDefined();
      try {
        await runner.cancel(id);
        expectCancelled(id);
        expect(stop).toHaveBeenCalledTimes(2);
      } finally {
        release.resolve();
      }
    }, 3000);
  });

  test("waitForCompletion should timeout if workflow takes too long", async () => {
    const id = await start([session]); // No timeout, will wait forever

    await expect(runner.waitForCompletion(id, 200)).rejects.toThrow(/timeout/i);
  });
});
