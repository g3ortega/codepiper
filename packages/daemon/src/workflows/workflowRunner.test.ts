import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { getEventListeners } from "node:events";
import type { SessionHandle } from "@codepiper/core";
import { Database } from "../db/db";
import { createWorkflowDb } from "../db/workflowDb";
import type { CreateSessionOptions, SessionManager } from "../sessions/sessionManager";
import { ResultExtractor } from "./resultExtractor";
import { WaitConditionPoller } from "./waitConditionPoller";
import { WorkflowRunner } from "./workflowRunner";
import type { SessionStep, WorkflowDefinition } from "./workflowTypes";

// Mock SessionManager
class MockSessionManager {
  private sessions = new Map<string, SessionHandle>();
  private callbacks: Array<() => void> = [];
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

    // Persist to database for tests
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

  // Test helper: simulate event completion
  simulateCompletion(sessionId: string, callback: () => void): void {
    this.callbacks.push(callback);
    setTimeout(callback, 100);
  }
}

describe("WorkflowRunner", () => {
  let db: Database;
  let sessionManager: MockSessionManager;
  let runner: WorkflowRunner;

  // Helper to create workflow in database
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

  describe("workflow execution", () => {
    test("prevents a saved workflow from launching an interactive-only provider", async () => {
      const workflow: WorkflowDefinition = {
        name: "interactive-only",
        steps: [
          { name: "open", type: "session", provider: "opencode", cwd: "/tmp", prompt: "test" },
        ],
      };
      createWorkflowInDb(workflow);
      const id = await runner.start(workflow);
      await runner.waitForCompletion(id, 1000);

      expect(runner.getExecution(id)?.status).toBe("failed");
      expect(runner.getExecution(id)?.error).toContain("interactive");
      expect(db.listSessions()).toHaveLength(0);
      expect(sessionManager.sentTexts).toHaveLength(0);
    });

    test("passes explicit model and effort to each workflow session", async () => {
      const workflow: WorkflowDefinition = {
        name: "session-choices",
        steps: [
          {
            name: "audit",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            model: "sonnet",
            effort: "high",
          },
          {
            name: "verify",
            type: "session",
            provider: "codex",
            cwd: "/tmp",
            model: "team/private",
          },
        ],
      };
      createWorkflowInDb(workflow);
      const id = await runner.start(workflow);
      await runner.waitForCompletion(id, 1500);
      expect(sessionManager.launches).toMatchObject([
        { provider: "claude-code", model: "sonnet", effort: "high", requireApiKey: true },
        { provider: "codex", model: "team/private" },
      ]);
      expect(runner.getExecution(id)?.status).toBe("completed");
    });

    test("should execute simple sequential workflow", async () => {
      const workflow: WorkflowDefinition = {
        name: "test-workflow",
        steps: [
          {
            name: "step1",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            prompt: "test prompt",
            wait: [{ type: "stop" }],
          },
        ],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow);
      expect(executionId).toBeDefined();

      await new Promise((resolve) => setTimeout(resolve, 50));

      const sessions = db.listSessions();
      expect(sessions.length).toBeGreaterThan(0);
      expect(sessionManager.launches[0]).toMatchObject({ billingMode: "api", requireApiKey: true });

      const sessionId = sessions[0].id;

      setTimeout(() => {
        db.insertEvent({
          sessionId,
          source: "hook",
          type: "Stop",
          payload: {},
        });
      }, 200);

      // Wait for execution
      await runner.waitForCompletion(executionId, 5000);

      const execution = runner.getExecution(executionId);
      expect(execution).toBeDefined();
      if (execution?.status !== "completed") {
        console.log("Execution error:", execution?.error);
      }
      expect(execution?.status).toBe("completed");
    });

    test("should handle workflow with no steps", async () => {
      const workflow: WorkflowDefinition = {
        name: "empty-workflow",
        steps: [],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow);
      await runner.waitForCompletion(executionId, 1000);

      const execution = runner.getExecution(executionId);
      expect(execution?.status).toBe("completed");
    });

    test("should track step status during execution", async () => {
      const workflow: WorkflowDefinition = {
        name: "test-workflow",
        steps: [
          {
            name: "step1",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            wait: [{ type: "stop", timeout: 500 }],
          },
        ],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow);

      // Check step is running
      const execution = runner.getExecution(executionId);
      const stepResult = execution?.stepResults.get("step1");
      expect(stepResult?.status).toBe("running");
    });
  });

  describe("wait conditions", () => {
    test("should wait for idle_prompt", async () => {
      const workflow: WorkflowDefinition = {
        name: "test-workflow",
        steps: [
          {
            name: "step1",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            wait: [{ type: "idle_prompt" }],
          },
        ],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow);

      await new Promise((resolve) => setTimeout(resolve, 50));

      const sessions = db.listSessions();
      const sessionId = sessions[0].id;

      // Simulate idle_prompt
      setTimeout(() => {
        db.insertEvent({
          sessionId,
          source: "hook",
          type: "Notification",
          payload: { notification_type: "idle_prompt" },
        });
      }, 100);

      await runner.waitForCompletion(executionId, 5000);

      const execution = runner.getExecution(executionId);
      expect(execution?.status).toBe("completed");
    });

    test("should handle timeout", async () => {
      const workflow: WorkflowDefinition = {
        name: "test-workflow",
        steps: [
          {
            name: "step1",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            wait: [{ type: "stop", timeout: 200 }],
          },
        ],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow);
      await runner.waitForCompletion(executionId, 5000);

      const execution = runner.getExecution(executionId);
      expect(execution?.status).toBe("failed");
      expect(execution?.error).toMatch(/timeout/i);
    });
  });

  describe("result extraction", () => {
    test("stops before the next session when a required result is absent", async () => {
      const workflow: WorkflowDefinition = {
        name: "missing-field",
        steps: [
          {
            name: "check",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            extract: { summary: { type: "regex", pattern: "RESULT: (.+)", required: true } },
          },
          {
            name: "fix",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            prompt: "Fix this: ${steps.check.summary}",
          },
        ],
      };
      createWorkflowInDb(workflow);
      const id = await runner.start(workflow);
      await runner.waitForCompletion(id, 1500);
      expect(runner.getExecution(id)?.status).toBe("failed");
      expect(runner.getExecution(id)?.error).toContain("summary");
      expect(sessionManager.launches).toHaveLength(1);
      expect(sessionManager.sentTexts).toHaveLength(0);
    });

    test("should extract results using regex", async () => {
      const workflow: WorkflowDefinition = {
        name: "test-workflow",
        steps: [
          {
            name: "step1",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            wait: [{ type: "stop" }],
            extract: {
              filename: {
                type: "regex",
                pattern: "Created: (.+)",
              },
            },
          },
        ],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow);

      await new Promise((resolve) => setTimeout(resolve, 50));

      const sessions = db.listSessions();
      const sessionId = sessions[0].id;

      // Insert transcript with extractable content
      db.insertEvent({
        sessionId,
        source: "transcript",
        type: "AssistantMessage",
        payload: { content: "Created: test.ts" },
      });

      setTimeout(() => {
        db.insertEvent({
          sessionId,
          source: "hook",
          type: "Stop",
          payload: {},
        });
      }, 200);

      await runner.waitForCompletion(executionId, 5000);

      const execution = runner.getExecution(executionId);
      const stepResult = execution?.stepResults.get("step1");
      expect(stepResult?.extractedData?.filename).toBe("test.ts");
    });
  });

  describe("context and variable substitution", () => {
    test("should substitute variables in prompts", async () => {
      const workflow: WorkflowDefinition = {
        name: "test-workflow",
        steps: [
          {
            name: "step1",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            prompt: "Process file: ${filename}",
            wait: [{ type: "stop", timeout: 500 }],
          },
        ],
      };

      const variables = { filename: "test.ts" };
      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow, undefined, variables);

      // The prompt should be substituted (verify through context)
      const execution = runner.getExecution(executionId);
      expect(execution?.context.filename).toBe("test.ts");
    });

    test("should store extracted data in context", async () => {
      const workflow: WorkflowDefinition = {
        name: "test-workflow",
        steps: [
          {
            name: "step1",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            wait: [{ type: "stop" }],
            extract: {
              result: {
                type: "regex",
                pattern: "Result: (.+)",
              },
            },
          },
        ],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow);

      await new Promise((resolve) => setTimeout(resolve, 50));

      const sessions = db.listSessions();
      const sessionId = sessions[0].id;

      db.insertEvent({
        sessionId,
        source: "transcript",
        type: "AssistantMessage",
        payload: { content: "Result: success" },
      });

      setTimeout(() => {
        db.insertEvent({
          sessionId,
          source: "hook",
          type: "Stop",
          payload: {},
        });
      }, 100);

      await runner.waitForCompletion(executionId, 5000);

      const execution = runner.getExecution(executionId);
      expect(execution?.context["steps.step1.result"]).toBe("success");
    });

    test("should substitute extracted values into later step prompts", async () => {
      const workflow: WorkflowDefinition = {
        name: "test-workflow-substitution",
        steps: [
          {
            name: "step1",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            wait: [{ type: "stop" }],
            extract: {
              summary: {
                type: "regex",
                pattern: "Summary: (.+)",
              },
            },
          },
          {
            name: "step2",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            prompt: "Use summary: ${steps.step1.summary}",
          },
        ],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow);
      await new Promise((resolve) => setTimeout(resolve, 50));

      const sessions = db.listSessions();
      expect(sessions.length).toBeGreaterThan(0);

      const firstSessionId = sessions[0].id;
      db.insertEvent({
        sessionId: firstSessionId,
        source: "transcript",
        type: "AssistantMessage",
        payload: { content: "Summary: alpha" },
      });
      db.insertEvent({
        sessionId: firstSessionId,
        source: "hook",
        type: "Stop",
        payload: {},
      });

      await runner.waitForCompletion(executionId, 5000);

      const execution = runner.getExecution(executionId);
      expect(execution?.status).toBe("completed");
      expect(sessionManager.sentTexts.some((entry) => entry.text === "Use summary: alpha")).toBe(
        true
      );
    });
  });

  describe("advanced step types", () => {
    test("should execute conditional branches based on evaluated conditions", async () => {
      const workflow: WorkflowDefinition = {
        name: "test-workflow-conditional",
        steps: [
          {
            name: "run-tests",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            wait: [{ type: "stop" }],
            extract: {
              failures: {
                type: "regex",
                pattern: "Failures: (\\d+)",
              },
            },
          },
          {
            name: "check-results",
            type: "if",
            condition: "${steps.run-tests.failures} > 0",
            then: [
              {
                name: "needs-fixes",
                type: "log",
                message: "Fixes required",
              },
            ],
            else: [
              {
                name: "already-clean",
                type: "log",
                message: "No fixes needed",
              },
            ],
          },
        ],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow);
      await new Promise((resolve) => setTimeout(resolve, 50));

      const firstSessionId = db.listSessions()[0]?.id;
      expect(firstSessionId).toBeDefined();
      if (firstSessionId) {
        db.insertEvent({
          sessionId: firstSessionId,
          source: "transcript",
          type: "AssistantMessage",
          payload: { content: "Failures: 2" },
        });
        db.insertEvent({
          sessionId: firstSessionId,
          source: "hook",
          type: "Stop",
          payload: {},
        });
      }

      await runner.waitForCompletion(executionId, 5000);

      const execution = runner.getExecution(executionId);
      expect(execution?.status).toBe("completed");
      expect(execution?.stepResults.get("check-results")?.status).toBe("completed");
      expect(execution?.stepResults.get("needs-fixes")?.status).toBe("completed");
      expect(execution?.stepResults.get("already-clean")).toBeUndefined();
    });

    test("should execute parallel steps and expose branch context for later steps", async () => {
      const workflow: WorkflowDefinition = {
        name: "test-workflow-parallel",
        steps: [
          {
            name: "fanout",
            type: "parallel",
            waitFor: "all",
            steps: [
              {
                name: "child-a",
                type: "session",
                provider: "claude-code",
                cwd: "/tmp",
                wait: [{ type: "stop" }],
                extract: {
                  value: {
                    type: "regex",
                    pattern: "Value: (.+)",
                  },
                },
              },
              {
                name: "child-b",
                type: "session",
                provider: "claude-code",
                cwd: "/tmp",
                wait: [{ type: "stop" }],
                extract: {
                  value: {
                    type: "regex",
                    pattern: "Value: (.+)",
                  },
                },
              },
            ],
          },
          {
            name: "synthesize",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            prompt: "Combine ${steps.child-a.value} and ${steps.child-b.value}",
          },
        ],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow);

      for (let i = 0; i < 20; i++) {
        const sessions = db.listSessions();
        if (sessions.length >= 2) {
          db.insertEvent({
            sessionId: sessions[0].id,
            source: "transcript",
            type: "AssistantMessage",
            payload: { content: "Value: alpha" },
          });
          db.insertEvent({
            sessionId: sessions[0].id,
            source: "hook",
            type: "Stop",
            payload: {},
          });

          db.insertEvent({
            sessionId: sessions[1].id,
            source: "transcript",
            type: "AssistantMessage",
            payload: { content: "Value: beta" },
          });
          db.insertEvent({
            sessionId: sessions[1].id,
            source: "hook",
            type: "Stop",
            payload: {},
          });
          break;
        }

        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      await runner.waitForCompletion(executionId, 5000);

      const execution = runner.getExecution(executionId);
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
      const workflow: WorkflowDefinition = {
        name: "test-workflow-parallel-any",
        steps: [
          {
            name: "fanout-any",
            type: "parallel",
            waitFor: "any",
            steps: [
              {
                name: "fast-branch",
                type: "session",
                provider: "claude-code",
                cwd: "/tmp",
              },
              {
                name: "slow-branch",
                type: "session",
                provider: "claude-code",
                cwd: "/tmp",
                wait: [{ type: "timeout", timeout: 400 }],
              },
            ],
          },
          {
            name: "after-any",
            type: "log",
            message: "continued",
          },
        ],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow);
      const startedAt = Date.now();
      await runner.waitForCompletion(executionId, 3000);
      const elapsedMs = Date.now() - startedAt;

      const execution = runner.getExecution(executionId);
      expect(execution?.status).toBe("completed");
      expect(execution?.stepResults.get("fanout-any")?.status).toBe("completed");
      expect(execution?.stepResults.get("after-any")?.status).toBe("completed");
      expect(elapsedMs).toBeLessThan(350);

      // Allow detached branches to settle before DB teardown.
      await new Promise((resolve) => setTimeout(resolve, 500));
    });

    test("waitFor=none should not block workflow progression", async () => {
      const workflow: WorkflowDefinition = {
        name: "test-workflow-parallel-none",
        steps: [
          {
            name: "fanout-none",
            type: "parallel",
            waitFor: "none",
            steps: [
              {
                name: "instant-branch",
                type: "log",
                message: "started",
              },
              {
                name: "background-branch",
                type: "session",
                provider: "claude-code",
                cwd: "/tmp",
                wait: [{ type: "timeout", timeout: 400 }],
              },
            ],
          },
          {
            name: "after-none",
            type: "log",
            message: "continued",
          },
        ],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow);
      const startedAt = Date.now();
      await runner.waitForCompletion(executionId, 3000);
      const elapsedMs = Date.now() - startedAt;

      const execution = runner.getExecution(executionId);
      expect(execution?.status).toBe("completed");
      expect(execution?.stepResults.get("fanout-none")?.status).toBe("completed");
      expect(execution?.stepResults.get("after-none")?.status).toBe("completed");
      expect(elapsedMs).toBeLessThan(300);

      // Allow detached branches to settle before DB teardown.
      await new Promise((resolve) => setTimeout(resolve, 500));
    });

    test("should execute foreach step for each item", async () => {
      const workflow: WorkflowDefinition = {
        name: "test-workflow-foreach",
        steps: [
          {
            name: "process-files",
            type: "foreach",
            items: "${files}",
            step: {
              name: "process-file",
              type: "log",
              message: "Processing ${item}",
            },
          },
        ],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow, undefined, {
        files: ["a.ts", "b.ts"],
      });
      await runner.waitForCompletion(executionId, 5000);

      const execution = runner.getExecution(executionId);
      expect(execution?.status).toBe("completed");
      expect(execution?.stepResults.get("process-files")?.status).toBe("completed");
      expect(execution?.stepResults.get("process-file[0]")?.status).toBe("completed");
      expect(execution?.stepResults.get("process-file[1]")?.status).toBe("completed");
      expect(execution?.context.steps?.["process-files"]?.results).toEqual(["a.ts", "b.ts"]);
    });
  });

  describe("error handling", () => {
    test("should mark workflow as failed on step error", async () => {
      const workflow: WorkflowDefinition = {
        name: "test-workflow",
        steps: [
          {
            name: "step1",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            wait: [{ type: "stop", timeout: 200 }], // Timeout quickly
            onError: "fail",
          },
        ],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow);
      await runner.waitForCompletion(executionId, 2000);

      const execution = runner.getExecution(executionId);
      expect(execution?.status).toBe("failed");
    });

    test("should continue on error when onError=continue", async () => {
      const workflow: WorkflowDefinition = {
        name: "test-workflow",
        steps: [
          {
            name: "step1",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            wait: [{ type: "stop", timeout: 100 }],
            onError: "continue",
          },
          {
            name: "step2",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            wait: [{ type: "stop", timeout: 100 }],
          },
        ],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow);
      await runner.waitForCompletion(executionId, 5000);

      const execution = runner.getExecution(executionId);
      const step1 = execution?.stepResults.get("step1");
      const step2 = execution?.stepResults.get("step2");

      expect(step1?.status).toBe("failed");
      expect(step2?.status).toBe("failed"); // Also failed due to timeout
    });

    test("should retry failed step and complete when a later attempt succeeds", async () => {
      const originalCreateSession = sessionManager.createSession.bind(sessionManager);
      let createAttempts = 0;

      sessionManager.createSession = async (options: CreateSessionOptions) => {
        createAttempts++;
        if (createAttempts === 1) {
          throw new Error("Transient session creation failure");
        }
        return await originalCreateSession(options);
      };

      const workflow: WorkflowDefinition = {
        name: "test-workflow-retry-success",
        steps: [
          {
            name: "step1",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            wait: [{ type: "stop" }],
            onError: "retry",
            retry: { maxAttempts: 2, delay: 10 },
          },
        ],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow);

      // Wait until retry attempt creates a session, then emit Stop event.
      let sessionId: string | undefined;
      for (let i = 0; i < 20; i++) {
        const sessions = db.listSessions();
        if (sessions.length > 0) {
          sessionId = sessions[sessions.length - 1].id;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      expect(sessionId).toBeDefined();
      if (sessionId) {
        setTimeout(() => {
          db.insertEvent({
            sessionId,
            source: "hook",
            type: "Stop",
            payload: {},
          });
        }, 100);
      }

      await runner.waitForCompletion(executionId, 5000);

      const execution = runner.getExecution(executionId);
      expect(execution?.status).toBe("completed");
      expect(createAttempts).toBe(2);

      const steps = createWorkflowDb(db).getSteps(executionId);
      expect(steps).toHaveLength(2);
      expect(steps[0].status).toBe("failed");
      expect(steps[1].status).toBe("completed");
    });

    test("a retry closes the terminal of the failed attempt and leaves the last one open", async () => {
      const workflow: WorkflowDefinition = {
        name: "retry-terminals",
        steps: [
          {
            name: "step1",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            wait: [{ type: "stop", timeout: 20 }],
            onError: "retry",
            retry: { maxAttempts: 3, delay: 0 },
          },
        ],
      };
      createWorkflowInDb(workflow);
      const id = await runner.start(workflow);
      await runner.waitForCompletion(id, 5000);
      expect(runner.getExecution(id)?.status).toBe("failed");
      const attempts = createWorkflowDb(db).getSteps(id);
      expect(
        attempts.map((step) => sessionManager.getSession(step.sessionId ?? "")?.status)
      ).toEqual(["STOPPED", "STOPPED", "RUNNING"]);
    });

    test("a forgotten variable stops the step before a paid conversation opens", async () => {
      const step = { name: "a", type: "session", provider: "claude-code", cwd: "/tmp" } as const;
      for (const [name, change] of [
        ["prompt", { prompt: "Review ${FEATURE}" }],
        ["cwd", { cwd: "/work/${FEATURE}" }],
      ] as const) {
        const workflow: WorkflowDefinition = { name, steps: [{ ...step, ...change }] };
        createWorkflowInDb(workflow);
        const id = await runner.start(workflow);
        await runner.waitForCompletion(id, 1000);
        expect(runner.getExecution(id)?.error).toContain(
          `Unresolved variable in ${name}: \${FEATURE}`
        );
      }
      expect(sessionManager.launches).toHaveLength(0);
    });

    test("a condition can compare text that itself contains a variable name", async () => {
      const workflow: WorkflowDefinition = {
        name: "finding",
        steps: [
          {
            name: "check",
            type: "if",
            condition: "none != ${finding}",
            then: [{ name: "fix", type: "log", message: "fix" }],
          },
        ],
      };
      createWorkflowInDb(workflow);
      const id = await runner.start(workflow, undefined, { finding: "`${name}` is not escaped" });
      await runner.waitForCompletion(id, 1000);
      expect(runner.getExecution(id)?.stepResults.get("fix")?.status).toBe("completed");
    });

    test("should fail after max retry attempts are exhausted", async () => {
      let createAttempts = 0;
      sessionManager.createSession = async (_options: CreateSessionOptions) => {
        createAttempts++;
        throw new Error("Permanent session creation failure");
      };

      const workflow: WorkflowDefinition = {
        name: "test-workflow-retry-fail",
        steps: [
          {
            name: "step1",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            onError: "retry",
            retry: { maxAttempts: 3, delay: 0 },
          },
        ],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow);
      await runner.waitForCompletion(executionId, 5000);

      const execution = runner.getExecution(executionId);
      expect(execution?.status).toBe("failed");
      expect(execution?.error).toContain("failed after 3 attempt(s)");
      expect(createAttempts).toBe(3);

      const steps = createWorkflowDb(db).getSteps(executionId);
      expect(steps).toHaveLength(3);
      expect(steps.every((s) => s.status === "failed")).toBe(true);
    });
  });

  describe("execution management", () => {
    test("should list executions", async () => {
      const workflow: WorkflowDefinition = {
        name: "test-workflow",
        steps: [],
      };

      createWorkflowInDb(workflow);

      await runner.start(workflow);
      await runner.start(workflow);

      const executions = Array.from(runner.executions.values(), (run) => run.execution);
      expect(executions.length).toBe(2);
    });

    test("should get execution by id", async () => {
      const workflow: WorkflowDefinition = {
        name: "test-workflow",
        steps: [],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow);
      const execution = runner.getExecution(executionId);

      expect(execution).toBeDefined();
      expect(execution?.id).toBe(executionId);
    });

    test("should return undefined for non-existent execution", () => {
      const execution = runner.getExecution("non-existent");
      expect(execution).toBeUndefined();
    });
  });

  describe("cancellation", () => {
    const session: SessionStep = {
      name: "work",
      type: "session",
      provider: "claude-code",
      cwd: "/tmp",
      wait: [{ type: "stop" }],
    };

    async function start(steps: WorkflowDefinition["steps"]) {
      const workflow = { name: "cancel", steps };
      createWorkflowInDb(workflow);
      return runner.start(workflow);
    }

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
      const firstId = runner.getExecution(first)?.stepResults.get("work")?.sessionId;
      const secondId = runner.getExecution(second)?.stepResults.get("work")?.sessionId;
      if (!(firstId && secondId)) throw new Error("Missing test sessions");
      await runner.cancel(first);
      db.insertEvent({ sessionId: secondId, type: "Stop", source: "hook", payload: {} });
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

  describe("waitForCompletion", () => {
    test("should wait for workflow to complete", async () => {
      const workflow: WorkflowDefinition = {
        name: "test-workflow",
        steps: [],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow);
      await runner.waitForCompletion(executionId, 1000);

      const execution = runner.getExecution(executionId);
      expect(execution?.status).toBe("completed");
    });

    test("should timeout if workflow takes too long", async () => {
      const workflow: WorkflowDefinition = {
        name: "test-workflow",
        steps: [
          {
            name: "step1",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            wait: [{ type: "stop" }], // No timeout, will wait forever
          },
        ],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow);

      await expect(runner.waitForCompletion(executionId, 200)).rejects.toThrow(/timeout/i);
    });
  });

  describe("edge cases", () => {
    test("should handle workflow with multiple sequential steps", async () => {
      const workflow: WorkflowDefinition = {
        name: "test-workflow",
        steps: [
          {
            name: "step1",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            wait: [{ type: "stop", timeout: 500 }],
            onError: "continue", // Continue on error so step2 runs
          },
          {
            name: "step2",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            wait: [{ type: "stop", timeout: 500 }],
          },
        ],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow);
      await runner.waitForCompletion(executionId, 5000);

      const execution = runner.getExecution(executionId);
      expect(execution?.stepResults.size).toBe(2);

      // Both steps should have been attempted
      const step1 = execution?.stepResults.get("step1");
      const step2 = execution?.stepResults.get("step2");
      expect(step1).toBeDefined();
      expect(step2).toBeDefined();
    });

    test("should handle missing wait conditions", async () => {
      const workflow: WorkflowDefinition = {
        name: "test-workflow",
        steps: [
          {
            name: "step1",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            // No wait conditions - should complete immediately after spawn
          },
        ],
      };

      createWorkflowInDb(workflow);

      const executionId = await runner.start(workflow);
      await runner.waitForCompletion(executionId, 1000);

      const execution = runner.getExecution(executionId);
      expect(execution?.status).toBe("completed");
    });
  });
});
