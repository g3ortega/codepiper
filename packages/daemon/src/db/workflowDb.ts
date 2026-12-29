/**
 * Workflow database operations
 */

import type { Database as BunDatabase } from "bun:sqlite";
import type { WorkflowSource } from "../workflows/workflowSource";
import type { Database } from "./db";

export type WorkflowExecutionStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

export type WorkflowStepStatus = "pending" | "running" | "completed" | "failed" | "skipped";

export interface Workflow {
  id: string;
  name: string;
  description?: string;
  definition: any;
  /** The text it was saved from. Workflows from older versions have none. */
  source?: WorkflowSource;
  /** Counts the saves. An update must name the revision that it replaces. */
  revision: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface WorkflowExecution {
  id: string;
  workflowId: string;
  status: WorkflowExecutionStatus;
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
  status: WorkflowStepStatus;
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
  status: WorkflowExecutionStatus;
  context?: any;
  definition?: any;
}

export interface UpdateExecutionParams {
  status?: WorkflowExecutionStatus;
  completedAt?: Date;
  errorMessage?: string;
  context?: any;
}

export interface ListExecutionsOptions {
  status?: WorkflowExecutionStatus;
  limit?: number;
}

export interface CreateStepParams {
  executionId: string;
  stepName: string;
  sessionId?: string;
  status: WorkflowStepStatus;
}

export interface UpdateStepParams {
  sessionId?: string;
  status?: WorkflowStepStatus;
  startedAt?: Date;
  completedAt?: Date;
  result?: any;
  errorMessage?: string;
}

export interface GetStepsOptions {
  status?: WorkflowStepStatus;
}

export interface WorkflowDb {
  // Workflow operations
  createWorkflow(params: CreateWorkflowParams): void;
  getWorkflow(id: string): Workflow | undefined;
  /** Replaces the workflow if it still has this revision. Returns whether it did. */
  updateWorkflow(params: CreateWorkflowParams, revision: number): boolean;
  deleteWorkflow(id: string): void;
  listWorkflows(): Workflow[];

  // Execution operations
  createExecution(params: CreateExecutionParams): void;
  getExecution(id: string): WorkflowExecution | undefined;
  updateExecution(id: string, params: UpdateExecutionParams): void;
  listExecutions(workflowId: string, options?: ListExecutionsOptions): WorkflowExecution[];

  // Step operations
  createStep(params: CreateStepParams): number;
  updateStep(id: number, params: UpdateStepParams): void;
  getSteps(executionId: string, options?: GetStepsOptions): WorkflowStep[];
}

const extended = new WeakSet<BunDatabase>();

/** Databases from older versions keep their rows and get these columns on first use. */
function addColumns(db: BunDatabase) {
  if (extended.has(db)) return;
  db.transaction(() => {
    for (const [table, column, type] of [
      ["workflows", "source_text", "TEXT"],
      ["workflows", "source_format", "TEXT"],
      ["workflows", "revision", "INTEGER NOT NULL DEFAULT 1"],
      ["workflow_executions", "definition_json", "TEXT"],
    ] as const) {
      const found = db
        .query("SELECT 1 FROM pragma_table_info(?) WHERE name = ?")
        .get(table, column);
      if (!found) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
  }).immediate();
  extended.add(db);
}

export function createWorkflowDb(db: Database): WorkflowDb {
  // Get access to underlying Bun database for raw queries
  const bunDb = (db as any).db;
  addColumns(bunDb);

  return {
    createWorkflow(params: CreateWorkflowParams): void {
      const now = Date.now();
      const stmt = bunDb.prepare(`
        INSERT INTO workflows (
          id, name, description, definition_json, source_text, source_format, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);

      stmt.run(
        params.id,
        params.name,
        params.description ?? null,
        JSON.stringify(params.definition),
        params.source?.text ?? null,
        params.source?.format ?? null,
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
      const updates: string[] = [];
      const values: unknown[] = [];

      if (params.status !== undefined) {
        updates.push("status = ?");
        values.push(params.status);
      }
      if (params.completedAt !== undefined) {
        updates.push("completed_at = ?");
        values.push(params.completedAt.getTime());
      }
      if (params.errorMessage !== undefined) {
        updates.push("error_message = ?");
        values.push(params.errorMessage);
      }
      if (params.context !== undefined) {
        updates.push("context_json = ?");
        values.push(JSON.stringify(params.context));
      }

      if (updates.length === 0) {
        return;
      }

      values.push(id);

      const sql = `UPDATE workflow_executions SET ${updates.join(", ")} WHERE id = ?`;
      const stmt = bunDb.prepare(sql);
      stmt.run(...values);
    },

    listExecutions(workflowId: string, options: ListExecutionsOptions = {}): WorkflowExecution[] {
      let sql = `SELECT id, workflow_id, status, started_at, completed_at, error_message, context_json
        FROM workflow_executions WHERE workflow_id = ?`;
      const values: unknown[] = [workflowId];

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

      stmt.run(params.executionId, params.stepName, params.sessionId ?? null, params.status);

      const result = bunDb.query("SELECT last_insert_rowid() as id").get() as { id: number };
      return result.id;
    },

    updateStep(id: number, params: UpdateStepParams): void {
      const updates: string[] = [];
      const values: unknown[] = [];

      if (params.sessionId !== undefined) {
        updates.push("session_id = ?");
        values.push(params.sessionId);
      }
      if (params.status !== undefined) {
        updates.push("status = ?");
        values.push(params.status);
      }
      if (params.startedAt !== undefined) {
        updates.push("started_at = ?");
        values.push(params.startedAt.getTime());
      }
      if (params.completedAt !== undefined) {
        updates.push("completed_at = ?");
        values.push(params.completedAt.getTime());
      }
      if (params.result !== undefined) {
        updates.push("result_json = ?");
        values.push(JSON.stringify(params.result));
      }
      if (params.errorMessage !== undefined) {
        updates.push("error_message = ?");
        values.push(params.errorMessage);
      }

      if (updates.length === 0) {
        return;
      }

      values.push(id);

      const sql = `UPDATE workflow_steps SET ${updates.join(", ")} WHERE id = ?`;
      const stmt = bunDb.prepare(sql);
      stmt.run(...values);
    },

    getSteps(executionId: string, options: GetStepsOptions = {}): WorkflowStep[] {
      let sql = "SELECT * FROM workflow_steps WHERE execution_id = ?";
      const values: unknown[] = [executionId];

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
    status: row.status as WorkflowExecutionStatus,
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
    status: row.status as WorkflowStepStatus,
    startedAt: row.started_at ? new Date(row.started_at) : undefined,
    completedAt: row.completed_at ? new Date(row.completed_at) : undefined,
    result: row.result_json ? JSON.parse(row.result_json) : undefined,
    errorMessage: row.error_message ?? undefined,
  };
}
