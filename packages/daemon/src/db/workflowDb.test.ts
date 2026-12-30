import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { StepStatus, WorkflowStatus } from "../workflows/workflowTypes";
import { Database } from "./db";
import { createWorkflowDb } from "./workflowDb";

const newWorkflow = (id: string) => ({ id, name: "Test Workflow", definition: { steps: [] } });
const newRun = (id: string, status: WorkflowStatus = "running") => ({
  id,
  workflowId: "wf-test",
  status,
});
const newStep = (stepName: string, change: { status?: StepStatus; sessionId?: string } = {}) => ({
  executionId: "exec-test",
  stepName,
  status: "running" as const,
  ...change,
});

describe("WorkflowDb", () => {
  let db: Database;
  let workflowDb: ReturnType<typeof createWorkflowDb>;

  beforeEach(async () => {
    db = new Database(":memory:");
    await db.init();
    workflowDb = createWorkflowDb(db);
  });

  afterEach(() => {
    db.close();
  });

  describe("Workflow CRUD", () => {
    test("createWorkflow - creates a new workflow", () => {
      const workflow = {
        id: "wf-1",
        name: "Test Workflow",
        description: "A test workflow",
        definition: {
          steps: [
            {
              name: "step1",
              type: "session",
              provider: "claude-code",
              prompt: "test",
            },
          ],
        },
      };

      workflowDb.createWorkflow(workflow);

      const retrieved = workflowDb.getWorkflow("wf-1");
      expect(retrieved).toBeDefined();
      expect(retrieved?.id).toBe("wf-1");
      expect(retrieved?.name).toBe("Test Workflow");
      expect(retrieved?.description).toBe("A test workflow");
      expect(retrieved?.definition).toEqual(workflow.definition);
      expect(retrieved?.createdAt).toBeInstanceOf(Date);
      expect(retrieved?.updatedAt).toBeInstanceOf(Date);
    });

    test("createWorkflow - workflow without description", () => {
      workflowDb.createWorkflow(newWorkflow("wf-2"));

      const retrieved = workflowDb.getWorkflow("wf-2");
      expect(retrieved).toBeDefined();
      expect(retrieved?.description).toBeUndefined();
    });

    test("getWorkflow - returns undefined for non-existent workflow", () => {
      const retrieved = workflowDb.getWorkflow("non-existent");
      expect(retrieved).toBeUndefined();
    });

    test("updateWorkflow replaces only the revision that was read", () => {
      const first = newWorkflow("wf-3");
      workflowDb.createWorkflow(first);
      const revision = Number(workflowDb.getWorkflow("wf-3")?.revision);
      const source = { text: "# why\nname: Updated\nsteps: []\n", format: "yaml" as const };
      const edited = { ...first, name: "Updated", description: "Added", source };
      const saved = { ...edited, revision: revision + 1 };
      expect(workflowDb.updateWorkflow(edited, revision)).toBe(true);
      expect(workflowDb.getWorkflow("wf-3")).toMatchObject(saved);
      expect(workflowDb.updateWorkflow({ ...edited, name: "Too late" }, revision)).toBe(false);
      expect(workflowDb.getWorkflow("wf-3")).toMatchObject(saved);
    });

    test("an edit of a deleted workflow never replaces a new one with the same ID", () => {
      const first = newWorkflow("wf-4");
      workflowDb.createWorkflow(first);
      // Workflows from before the upgrade have revision 1.
      db.db.run("UPDATE workflows SET revision = 1 WHERE id = 'wf-4'");
      workflowDb.deleteWorkflow("wf-4");
      workflowDb.createWorkflow({ ...first, name: "Second" });
      expect(workflowDb.updateWorkflow({ ...first, name: "Stale" }, 1)).toBe(false);
      expect(workflowDb.getWorkflow("wf-4")?.name).toBe("Second");
    });

    test("a database from an older version keeps its workflows and runs", async () => {
      const definition = { name: "Old", env: { CI: "1" }, steps: [{ name: "a", type: "log" }] };
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "workflow-db-"));
      const file = path.join(dir, "old.db");
      const old = new Database(file);
      old.db.exec(`
        CREATE TABLE workflows (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT,
          definition_json TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
        CREATE TABLE workflow_executions (id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL,
          status TEXT NOT NULL, started_at INTEGER NOT NULL, completed_at INTEGER,
          error_message TEXT, context_json TEXT,
          FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE);
        INSERT INTO workflows VALUES ('old', 'Old', NULL, '${JSON.stringify(definition)}', 1, 2);
        INSERT INTO workflow_executions VALUES ('run', 'old', 'completed', 3, 4, NULL, NULL);
      `);
      const again = new Database(file);
      try {
        for (const db of [old, again]) {
          await db.init();
          const opened = createWorkflowDb(db);
          expect(opened.getWorkflow("old")).toMatchObject({ definition, revision: 1 });
          expect(opened.getWorkflow("old")?.source).toBeUndefined();
          expect(opened.getExecution("run")).toMatchObject({ status: "completed" });
        }
      } finally {
        old.close();
        again.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    test("deleteWorkflow - deletes a workflow", () => {
      workflowDb.createWorkflow(newWorkflow("wf-5"));
      expect(workflowDb.getWorkflow("wf-5")).toBeDefined();

      workflowDb.deleteWorkflow("wf-5");
      expect(workflowDb.getWorkflow("wf-5")).toBeUndefined();
    });

    test("listWorkflows - returns all workflows", () => {
      workflowDb.createWorkflow(newWorkflow("wf-1"));
      workflowDb.createWorkflow(newWorkflow("wf-2"));

      const workflows = workflowDb.listWorkflows();
      expect(workflows).toHaveLength(2);
      expect(workflows.map((w) => w.id).sort()).toEqual(["wf-1", "wf-2"]);
    });

    test("listWorkflows - returns empty array when no workflows", () => {
      const workflows = workflowDb.listWorkflows();
      expect(workflows).toEqual([]);
    });
  });

  describe("Workflow Execution CRUD", () => {
    beforeEach(() => workflowDb.createWorkflow(newWorkflow("wf-test")));

    test("createExecution - creates a new execution", () => {
      const execution = {
        id: "exec-1",
        workflowId: "wf-test",
        status: "pending" as const,
        context: { var1: "value1" },
      };

      workflowDb.createExecution(execution);

      const retrieved = workflowDb.getExecution("exec-1");
      expect(retrieved).toBeDefined();
      expect(retrieved?.id).toBe("exec-1");
      expect(retrieved?.workflowId).toBe("wf-test");
      expect(retrieved?.status).toBe("pending");
      expect(retrieved?.context).toEqual({ var1: "value1" });
      expect(retrieved?.startedAt).toBeInstanceOf(Date);
      expect(retrieved?.completedAt).toBeUndefined();
      expect(retrieved?.errorMessage).toBeUndefined();
    });

    test("createExecution - execution without context", () => {
      workflowDb.createExecution(newRun("exec-2", "pending"));

      const retrieved = workflowDb.getExecution("exec-2");
      expect(retrieved?.context).toBeUndefined();
    });

    test("getExecution - returns undefined for non-existent execution", () => {
      const retrieved = workflowDb.getExecution("non-existent");
      expect(retrieved).toBeUndefined();
    });

    test("updateExecution - updates status", () => {
      workflowDb.createExecution(newRun("exec-3", "pending"));

      workflowDb.updateExecution("exec-3", {
        status: "running",
      });

      const retrieved = workflowDb.getExecution("exec-3");
      expect(retrieved?.status).toBe("running");
    });

    test("updateExecution - updates completed_at and error_message", () => {
      workflowDb.createExecution(newRun("exec-4"));

      const completedAt = new Date();
      workflowDb.updateExecution("exec-4", {
        status: "failed",
        completedAt,
        errorMessage: "Something went wrong",
      });

      const retrieved = workflowDb.getExecution("exec-4");
      expect(retrieved?.status).toBe("failed");
      expect(retrieved?.completedAt).toBeInstanceOf(Date);
      expect(retrieved?.errorMessage).toBe("Something went wrong");
    });

    test("listExecutions - returns all executions for workflow", () => {
      workflowDb.createExecution(newRun("exec-1", "pending"));
      workflowDb.createExecution(newRun("exec-2"));

      const executions = workflowDb.listExecutions("wf-test");
      expect(executions).toHaveLength(2);
      expect(executions.map((e) => e.id).sort()).toEqual(["exec-1", "exec-2"]);
    });

    test("listExecutions - filters by status", () => {
      workflowDb.createExecution(newRun("exec-1", "completed"));
      workflowDb.createExecution(newRun("exec-2", "failed"));
      workflowDb.createExecution(newRun("exec-3", "completed"));

      const completedExecutions = workflowDb.listExecutions("wf-test", {
        status: "completed",
      });
      expect(completedExecutions).toHaveLength(2);
      expect(completedExecutions.map((e) => e.id).sort()).toEqual(["exec-1", "exec-3"]);
    });

    test("listExecutions - returns empty array when no executions", () => {
      const executions = workflowDb.listExecutions("wf-test");
      expect(executions).toEqual([]);
    });

    test("deleteExecution - cascades to delete steps", () => {
      workflowDb.createExecution(newRun("exec-test", "completed"));
      workflowDb.createStep(newStep("step1", { status: "completed" }));

      // Verify step exists
      const stepsBefore = workflowDb.getSteps("exec-test");
      expect(stepsBefore).toHaveLength(1);

      const bunDb = (db as any).db;
      const stmt = bunDb.prepare("DELETE FROM workflow_executions WHERE id = ?");
      stmt.run("exec-test");

      // Verify steps are deleted
      const stepsAfter = workflowDb.getSteps("exec-test");
      expect(stepsAfter).toEqual([]);
    });
  });

  describe("Workflow Step CRUD", () => {
    beforeEach(() => {
      workflowDb.createWorkflow(newWorkflow("wf-test"));
      workflowDb.createExecution(newRun("exec-test"));
    });

    test("createStep - creates a new step", () => {
      const step = {
        executionId: "exec-test",
        stepName: "step1",
        status: "pending" as const,
      };

      const stepId = workflowDb.createStep(step);

      expect(stepId).toBeGreaterThan(0);

      const steps = workflowDb.getSteps("exec-test");
      expect(steps).toHaveLength(1);
      expect(steps[0].id).toBe(stepId);
      expect(steps[0].stepName).toBe("step1");
      expect(steps[0].status).toBe("pending");
      expect(steps[0].sessionId).toBeUndefined();
      expect(steps[0].startedAt).toBeUndefined();
      expect(steps[0].completedAt).toBeUndefined();
    });

    test("createStep - creates step with session", () => {
      db.createSession({
        id: "session-1",
        provider: "claude-code",
        cwd: "/test",
        status: "RUNNING",
      });

      workflowDb.createStep(newStep("step-with-session", { sessionId: "session-1" }));

      const steps = workflowDb.getSteps("exec-test");
      expect(steps[0].sessionId).toBe("session-1");
    });

    test("updateStep - updates step status and timestamps", () => {
      const stepId = workflowDb.createStep(newStep("step2", { status: "pending" }));

      const startedAt = new Date();
      workflowDb.updateStep(stepId, {
        status: "running",
        startedAt,
      });

      const steps = workflowDb.getSteps("exec-test");
      expect(steps[0].status).toBe("running");
      expect(steps[0].startedAt).toBeInstanceOf(Date);

      const completedAt = new Date();
      workflowDb.updateStep(stepId, {
        status: "completed",
        completedAt,
        result: { output: "success" },
      });

      const updatedSteps = workflowDb.getSteps("exec-test");
      expect(updatedSteps[0].status).toBe("completed");
      expect(updatedSteps[0].completedAt).toBeInstanceOf(Date);
      expect(updatedSteps[0].result).toEqual({ output: "success" });
    });

    test("updateStep - updates error message", () => {
      const stepId = workflowDb.createStep(newStep("step3"));

      workflowDb.updateStep(stepId, {
        status: "failed",
        errorMessage: "Step failed",
      });

      const steps = workflowDb.getSteps("exec-test");
      expect(steps[0].status).toBe("failed");
      expect(steps[0].errorMessage).toBe("Step failed");
    });

    test("getSteps - returns all steps for execution in order", () => {
      workflowDb.createStep(newStep("step1", { status: "completed" }));
      workflowDb.createStep(newStep("step2"));
      workflowDb.createStep(newStep("step3", { status: "pending" }));

      const steps = workflowDb.getSteps("exec-test");
      expect(steps).toHaveLength(3);
      expect(steps.map((s) => s.stepName)).toEqual(["step1", "step2", "step3"]);
    });

    test("getSteps - returns empty array when no steps", () => {
      const steps = workflowDb.getSteps("exec-test");
      expect(steps).toEqual([]);
    });

    test("getSteps - filters by status", () => {
      workflowDb.createStep(newStep("step1", { status: "completed" }));
      workflowDb.createStep(newStep("step2", { status: "failed" }));
      workflowDb.createStep(newStep("step3", { status: "completed" }));

      const completedSteps = workflowDb.getSteps("exec-test", { status: "completed" });
      expect(completedSteps).toHaveLength(2);
      expect(completedSteps.map((s) => s.stepName)).toEqual(["step1", "step3"]);
    });
  });

  describe("Foreign Key Constraints", () => {
    test("deleteWorkflow - cascades to delete executions", () => {
      workflowDb.createWorkflow(newWorkflow("wf-test"));
      workflowDb.createExecution(newRun("exec-test", "completed"));

      workflowDb.deleteWorkflow("wf-test");

      const execution = workflowDb.getExecution("exec-test");
      expect(execution).toBeUndefined();
    });

    test("deleteSession - sets session_id to null in steps", () => {
      workflowDb.createWorkflow(newWorkflow("wf-test"));
      workflowDb.createExecution(newRun("exec-test"));

      db.createSession({
        id: "session-test",
        provider: "claude-code",
        cwd: "/test",
        status: "RUNNING",
      });

      // Create step with session
      workflowDb.createStep(newStep("step-with-session", { sessionId: "session-test" }));

      db.deleteSession("session-test");

      // Step should still exist but session_id should be null
      const steps = workflowDb.getSteps("exec-test");
      expect(steps).toHaveLength(1);
      expect(steps[0].sessionId).toBeUndefined();
    });
  });
});
