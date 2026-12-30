import type { SQLQueryBindings } from "bun:sqlite";
import type { WorkflowSource } from "../../../core";
import type { StepStatus, WorkflowStatus } from "../workflows/workflowTypes";
import type { Database } from "./db";
import { updateRow } from "./updateRow";

export interface Workflow {
  id: string;
  name: string;
  description?: string;
  definition: any;
  /** The text it was saved from. Workflows from older versions have none. */
  source?: WorkflowSource;
  /**
   * Goes up with each save. An update must name the revision that it replaces. It starts at the
   * time of creation, so an edit of a deleted workflow never replaces a new one with its ID.
   */
  revision: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface WorkflowExecution {
  id: string;
  workflowId: string;
  status: WorkflowStatus;
  startedAt: Date;
  completedAt?: Date;
  errorMessage?: string;
  context?: any;
  /** What this run executes, whatever happens to the workflow later. Lists of runs omit it. */
  definition?: any;
}

export interface WorkflowStep {
  id: number;
  executionId: string;
  stepName: string;
  sessionId?: string;
  status: StepStatus;
  startedAt?: Date;
  completedAt?: Date;
  result?: any;
  errorMessage?: string;
}

export interface CreateWorkflowParams {
  id: string;
  name: string;
  description?: string;
  definition: any;
  source?: WorkflowSource;
}

export interface CreateExecutionParams {
  id: string;
  workflowId: string;
  status: WorkflowStatus;
  context?: any;
  definition?: any;
}

export interface UpdateExecutionParams {
  status?: WorkflowStatus;
  completedAt?: Date;
  errorMessage?: string;
}

export interface ListExecutionsOptions {
  status?: WorkflowStatus;
  limit?: number;
}

export interface CreateStepParams {
  executionId: string;
  stepName: string;
  sessionId?: string;
  status: StepStatus;
}

export interface UpdateStepParams {
  sessionId?: string;
  status?: StepStatus;
  startedAt?: Date;
  completedAt?: Date;
  result?: any;
  errorMessage?: string;
}

export interface GetStepsOptions {
  status?: StepStatus;
}

export type WorkflowDb = ReturnType<typeof createWorkflowDb>;

export function createWorkflowDb(db: Database) {
  const bunDb = db.db;

  return {
    createWorkflow(params: CreateWorkflowParams): void {
      const now = Date.now();
      const stmt = bunDb.prepare(`
        INSERT INTO workflows (
          id, name, description, definition_json, source_text, source_format, created_at, updated_at,
          revision
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      stmt.run(
        params.id,
        params.name,
        params.description ?? null,
        JSON.stringify(params.definition),
        params.source?.text ?? null,
        params.source?.format ?? null,
        now,
        now,
        now
      );
    },

    getWorkflow(id: string): Workflow | undefined {
      const stmt = bunDb.prepare("SELECT * FROM workflows WHERE id = ?");
      const row = stmt.get(id) as any;

      if (!row) return undefined;

      return mapRowToWorkflow(row);
    },

    /** Replaces the workflow if it still has this revision. Returns whether it did. */
    updateWorkflow(params: CreateWorkflowParams, revision: number): boolean {
      const stmt = bunDb.prepare(`
        UPDATE workflows SET name = ?, description = ?, definition_json = ?, source_text = ?,
          source_format = ?, revision = revision + 1, updated_at = ?
        WHERE id = ? AND revision = ?
      `);
      const { changes } = stmt.run(
        params.name,
        params.description ?? null,
        JSON.stringify(params.definition),
        params.source?.text ?? null,
        params.source?.format ?? null,
        Date.now(),
        params.id,
        revision
      );
      return changes === 1;
    },

    deleteWorkflow(id: string): void {
      const stmt = bunDb.prepare("DELETE FROM workflows WHERE id = ?");
      stmt.run(id);
    },

    listWorkflows(): Workflow[] {
      const stmt = bunDb.prepare("SELECT * FROM workflows ORDER BY created_at DESC");
      const rows = stmt.all() as any[];

      return rows.map((row) => mapRowToWorkflow(row));
    },

    createExecution(params: CreateExecutionParams): void {
      const now = Date.now();
      const stmt = bunDb.prepare(`
        INSERT INTO workflow_executions (
          id, workflow_id, status, started_at, context_json, definition_json
        ) VALUES (?, ?, ?, ?, ?, ?)
      `);

      stmt.run(
        params.id,
        params.workflowId,
        params.status,
        now,
        params.context ? JSON.stringify(params.context) : null,
        params.definition ? JSON.stringify(params.definition) : null
      );
    },

    getExecution(id: string): WorkflowExecution | undefined {
      const stmt = bunDb.prepare("SELECT * FROM workflow_executions WHERE id = ?");
      const row = stmt.get(id) as any;

      if (!row) return undefined;

      return mapRowToExecution(row);
    },

    updateExecution(id: string, params: UpdateExecutionParams): void {
      updateRow(bunDb, "workflow_executions", id, {
        status: params.status,
        completed_at: params.completedAt?.getTime(),
        error_message: params.errorMessage,
      });
    },

    listExecutions(workflowId: string, options: ListExecutionsOptions = {}): WorkflowExecution[] {
      let sql = `SELECT id, workflow_id, status, started_at, completed_at, error_message, context_json
        FROM workflow_executions WHERE workflow_id = ?`;
      const values: SQLQueryBindings[] = [workflowId];

      if (options.status) {
        sql += " AND status = ?";
        values.push(options.status);
      }

      sql += " ORDER BY started_at DESC";

      if (options.limit) {
        sql += " LIMIT ?";
        values.push(options.limit);
      }

      const stmt = bunDb.prepare(sql);
      const rows = stmt.all(...values) as any[];

      return rows.map((row) => mapRowToExecution(row));
    },

    createStep(params: CreateStepParams): number {
      const stmt = bunDb.prepare(`
        INSERT INTO workflow_steps (
          execution_id, step_name, session_id, status
        ) VALUES (?, ?, ?, ?)
      `);

      const result = stmt.run(
        params.executionId,
        params.stepName,
        params.sessionId ?? null,
        params.status
      );
      return Number(result.lastInsertRowid);
    },

    updateStep(id: number, params: UpdateStepParams): void {
      updateRow(bunDb, "workflow_steps", id, {
        session_id: params.sessionId,
        status: params.status,
        started_at: params.startedAt?.getTime(),
        completed_at: params.completedAt?.getTime(),
        result_json: JSON.stringify(params.result),
        error_message: params.errorMessage,
      });
    },

    getSteps(executionId: string, options: GetStepsOptions = {}): WorkflowStep[] {
      let sql = "SELECT * FROM workflow_steps WHERE execution_id = ?";
      const values: SQLQueryBindings[] = [executionId];

      if (options.status) {
        sql += " AND status = ?";
        values.push(options.status);
      }

      sql += " ORDER BY id ASC";

      const stmt = bunDb.prepare(sql);
      const rows = stmt.all(...values) as any[];

      return rows.map((row) => mapRowToStep(row));
    },
  };
}

function mapRowToWorkflow(row: any): Workflow {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? undefined,
    definition: JSON.parse(row.definition_json),
    source:
      row.source_text === null ? undefined : { text: row.source_text, format: row.source_format },
    revision: row.revision,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

function mapRowToExecution(row: any): WorkflowExecution {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    status: row.status as WorkflowStatus,
    startedAt: new Date(row.started_at),
    completedAt: row.completed_at ? new Date(row.completed_at) : undefined,
    errorMessage: row.error_message ?? undefined,
    context: row.context_json ? JSON.parse(row.context_json) : undefined,
    definition: row.definition_json ? JSON.parse(row.definition_json) : undefined,
  };
}

function mapRowToStep(row: any): WorkflowStep {
  return {
    id: row.id,
    executionId: row.execution_id,
    stepName: row.step_name,
    sessionId: row.session_id ?? undefined,
    status: row.status as StepStatus,
    startedAt: row.started_at ? new Date(row.started_at) : undefined,
    completedAt: row.completed_at ? new Date(row.completed_at) : undefined,
    result: row.result_json ? JSON.parse(row.result_json) : undefined,
    errorMessage: row.error_message ?? undefined,
  };
}
