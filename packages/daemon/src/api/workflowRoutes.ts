import { isRecord } from "../../../core";
import {
  type CreateWorkflowParams,
  createWorkflowDb,
  type WorkflowDb,
  type WorkflowExecution,
  type WorkflowExecutionStatus,
} from "../db/workflowDb";
import { parseWorkflow } from "../workflows/workflowParser";
import { WorkflowRunner } from "../workflows/workflowRunner";
import {
  readSource,
  syntaxError,
  type WorkflowSource,
  withLines,
} from "../workflows/workflowSource";
import type { WorkflowValidationError } from "../workflows/workflowTypes";
import { validateWorkflow } from "../workflows/workflowValidator";
import { assertInputPolicyAllowed, enforceInputPolicyPreflight } from "./inputPolicy";
import type { RouteContext } from "./routes";

const activeWorkflowRunners = new Map<string, WorkflowRunner>();
const EXECUTION_TRACK_TIMEOUT_MS = 24 * 60 * 60 * 1000; // 24 hours
const VALID_WORKFLOW_EXECUTION_STATUSES = new Set<WorkflowExecutionStatus>([
  "pending",
  "running",
  "completed",
  "failed",
  "cancelled",
]);

async function trackExecutionLifecycle(executionId: string, runner: WorkflowRunner): Promise<void> {
  try {
    await runner.waitForCompletion(executionId, EXECUTION_TRACK_TIMEOUT_MS);
  } catch (error) {
    // Timeout or unexpected runner error should not crash route handling.
    console.warn(`[workflow] execution tracking ended for ${executionId}:`, error);
  } finally {
    activeWorkflowRunners.delete(executionId);
  }
}

export function clearActiveWorkflowRunnersForTests(): void {
  activeWorkflowRunners.clear();
}

export function registerActiveWorkflowRunnerForTests(
  executionId: string,
  runner: WorkflowRunner
): void {
  activeWorkflowRunners.set(executionId, runner);
}

function resolveExecutionForRoute(
  workflowDb: WorkflowDb,
  executionId: string,
  workflowId?: string
): { execution: WorkflowExecution } | { response: Response } {
  const execution = workflowDb.getExecution(executionId);
  if (!execution) {
    return {
      response: Response.json({ error: `Execution not found: ${executionId}` }, { status: 404 }),
    };
  }

  if (workflowId && execution.workflowId !== workflowId) {
    return {
      response: Response.json({ error: `Execution not found: ${executionId}` }, { status: 404 }),
    };
  }

  return { execution };
}

async function getExecutionWithSteps(
  ctx: RouteContext,
  executionId: string,
  workflowId?: string
): Promise<Response> {
  try {
    const workflowDb = createWorkflowDb(ctx.db);
    const resolved = resolveExecutionForRoute(workflowDb, executionId, workflowId);
    if ("response" in resolved) {
      return resolved.response;
    }

    const steps = workflowDb.getSteps(executionId);
    return Response.json({ execution: resolved.execution, steps });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Unknown error" },
      { status: 500 }
    );
  }
}

async function cancelExecutionById(
  ctx: RouteContext,
  executionId: string,
  workflowId?: string
): Promise<Response> {
  try {
    const workflowDb = createWorkflowDb(ctx.db);
    const resolved = resolveExecutionForRoute(workflowDb, executionId, workflowId);
    if ("response" in resolved) {
      return resolved.response;
    }
    const execution = resolved.execution;

    // Check if execution can be cancelled
    if (
      execution.status === "completed" ||
      execution.status === "failed" ||
      execution.status === "cancelled"
    ) {
      return Response.json(
        { error: `Cannot cancel execution with status: ${execution.status}` },
        { status: 400 }
      );
    }

    const runner = activeWorkflowRunners.get(executionId);
    if (runner) {
      try {
        await runner.cancel(executionId);
        activeWorkflowRunners.delete(executionId);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(
          `[workflow] failed to cancel execution ${executionId} via runner path: ${message}`
        );
        return Response.json(
          { error: "Failed to cancel active workflow execution" },
          { status: 500 }
        );
      }
    } else {
      // Fallback for stale/missing in-memory runner references
      // (e.g. daemon restart between execute and cancel).
      workflowDb.updateExecution(executionId, {
        status: "cancelled",
        completedAt: new Date(),
      });
    }

    return Response.json({ success: true, cancelMode: runner ? "runner" : "fallback" });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Unknown error" },
      { status: 500 }
    );
  }
}

type Checked = Omit<CreateWorkflowParams, "id"> | { errors: WorkflowValidationError[] };

/**
 * Reads `source`, or `name`, `description` and `definition`. The definition always comes from the
 * text, so the two cannot disagree. Only for new text: a saved workflow runs without this check.
 */
function checkWorkflow(body: Record<string, unknown>): Checked | Response {
  const refuse = (error: string) => Response.json({ error }, { status: 400 });
  let source: WorkflowSource | undefined;
  let raw = body.definition;
  if (body.source !== undefined) {
    const { text, format } = isRecord(body.source) ? body.source : {};
    if (typeof text !== "string" || (format !== "yaml" && format !== "json"))
      return refuse("source needs text, and yaml or json as its format");
    source = { text, format };
    try {
      raw = readSource(source);
    } catch (error) {
      return { errors: [syntaxError(source, error)] };
    }
    if (!isRecord(raw)) return { errors: [{ message: "Enter one workflow definition." }] };
  }
  if (!raw) return refuse("Missing required field: definition");
  if (!isRecord(raw)) return refuse("Invalid workflow definition: expected object");
  const name = source ? (raw.name ?? body.name) : body.name;
  const description = (source ? raw.description : body.description) ?? undefined;

  const definition = parseWorkflow(
    JSON.stringify({ ...raw, name, description: raw.description ?? description })
  );
  if (!(definition || source)) return refuse("Invalid workflow definition format");
  const errors: WorkflowValidationError[] = ["env", "cwd"]
    .filter((field) => raw[field] !== undefined)
    .map((path) => ({ message: `Set ${path} on each session step, not on the workflow.`, path }));
  if (description !== undefined && typeof description !== "string")
    errors.push({ message: "Use text for the description.", path: "description" });
  else if (definition) {
    errors.push(...validateWorkflow(definition));
    if (!errors.length) return { name: definition.name, description, definition, source };
  } else if (Array.isArray(raw.steps))
    errors.push({ message: "Give the workflow a name.", path: "name" });
  else errors.push({ message: "Use a list of steps.", path: "steps" });
  return { errors: source ? withLines(source, definition?.steps ?? [], errors) : errors };
}

const refuseWorkflow = (validationErrors: WorkflowValidationError[]) =>
  Response.json(
    { error: "Workflow definition validation failed", validationErrors },
    { status: 422 }
  );

/**
 * POST /workflows - Create a new workflow
 */
export async function handleCreateWorkflow(req: Request, ctx: RouteContext): Promise<Response> {
  const body: unknown = await req.json().catch(() => undefined);
  if (!isRecord(body))
    return Response.json({ error: "Invalid JSON in request body" }, { status: 400 });
  const { id } = body;
  if (typeof id !== "string" || !id)
    return Response.json({ error: "Missing required field: id" }, { status: 400 });
  if (!(body.name || body.source))
    return Response.json({ error: "Missing required field: name" }, { status: 400 });
  const checked = checkWorkflow(body);
  if (checked instanceof Response) return checked;
  if ("errors" in checked) return refuseWorkflow(checked.errors);

  const workflowDb = createWorkflowDb(ctx.db);
  try {
    workflowDb.createWorkflow({ id, ...checked });
    return Response.json({ workflow: workflowDb.getWorkflow(id) }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    if (message.includes("UNIQUE constraint failed")) {
      // After a lost reply, the saved workflow tells the sender that the first request worked.
      return Response.json(
        { error: `Workflow already exists: ${id}`, workflow: workflowDb.getWorkflow(id) },
        { status: 409 }
      );
    }
    return Response.json({ error: message }, { status: 500 });
  }
}

/**
 * PUT /workflows/:id - Replace a workflow. `revision` is the one that the person edited.
 */
export async function handleUpdateWorkflow(
  req: Request,
  ctx: RouteContext,
  id: string
): Promise<Response> {
  const body: unknown = await req.json().catch(() => undefined);
  if (!isRecord(body))
    return Response.json({ error: "Invalid JSON in request body" }, { status: 400 });
  const { revision } = body;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision))
    return Response.json({ error: "Missing required field: revision" }, { status: 400 });
  const checked = checkWorkflow(body);
  if (checked instanceof Response) return checked;
  if ("errors" in checked) return refuseWorkflow(checked.errors);

  const workflowDb = createWorkflowDb(ctx.db);
  const updated = workflowDb.updateWorkflow({ id, ...checked }, revision);
  const workflow = workflowDb.getWorkflow(id);
  if (!workflow) return Response.json({ error: `Workflow not found: ${id}` }, { status: 404 });
  if (updated) return Response.json({ workflow });
  return Response.json(
    { error: "This workflow changed after you opened it. Nothing was saved.", workflow },
    { status: 409 }
  );
}

/**
 * POST /workflows/validate - Check a workflow without saving it
 */
export async function handleValidateWorkflow(req: Request, _ctx: RouteContext): Promise<Response> {
  const body: unknown = await req.json().catch(() => undefined);
  if (!isRecord(body))
    return Response.json({ error: "Invalid JSON in request body" }, { status: 400 });
  const checked = checkWorkflow(body);
  if (checked instanceof Response) return checked;
  const validationErrors = "errors" in checked ? checked.errors : [];
  return Response.json({ valid: !validationErrors.length, validationErrors });
}

/**
 * GET /workflows - List all workflows
 */
export async function handleListWorkflows(_req: Request, ctx: RouteContext): Promise<Response> {
  try {
    const workflowDb = createWorkflowDb(ctx.db);
    const workflows = workflowDb.listWorkflows();

    return Response.json({ workflows });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Unknown error" },
      { status: 500 }
    );
  }
}

/**
 * GET /workflows/:id - Get a specific workflow
 */
export async function handleGetWorkflow(
  _req: Request,
  ctx: RouteContext,
  workflowId: string
): Promise<Response> {
  try {
    const workflowDb = createWorkflowDb(ctx.db);
    const workflow = workflowDb.getWorkflow(workflowId);

    if (!workflow) {
      return Response.json({ error: `Workflow not found: ${workflowId}` }, { status: 404 });
    }

    return Response.json({ workflow });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Unknown error" },
      { status: 500 }
    );
  }
}

/**
 * DELETE /workflows/:id - Delete a workflow
 */
export async function handleDeleteWorkflow(
  _req: Request,
  ctx: RouteContext,
  workflowId: string
): Promise<Response> {
  try {
    const workflowDb = createWorkflowDb(ctx.db);

    // Check if workflow exists
    const workflow = workflowDb.getWorkflow(workflowId);
    if (!workflow) {
      return Response.json({ error: `Workflow not found: ${workflowId}` }, { status: 404 });
    }

    workflowDb.deleteWorkflow(workflowId);

    return Response.json({ success: true });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Unknown error" },
      { status: 500 }
    );
  }
}

/**
 * POST /workflows/:id/execute - Start workflow execution
 */
export async function handleExecuteWorkflow(
  req: Request,
  ctx: RouteContext,
  workflowId: string
): Promise<Response> {
  let body: any;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON in request body" }, { status: 400 });
  }

  try {
    const variables = body.variables ?? {};
    if (!isRecord(variables)) {
      return Response.json({ error: "Invalid variables: expected object" }, { status: 400 });
    }

    const workflowDb = createWorkflowDb(ctx.db);

    // Check if workflow exists
    const workflow = workflowDb.getWorkflow(workflowId);
    if (!workflow) {
      return Response.json({ error: `Workflow not found: ${workflowId}` }, { status: 404 });
    }

    const executionId = crypto.randomUUID();

    // Create execution record with pending status
    workflowDb.createExecution({
      id: executionId,
      workflowId,
      status: "pending",
      context: variables,
      definition: workflow.definition,
    });

    // Start workflow execution in background
    if (ctx.sessionManager) {
      const runner = new WorkflowRunner({
        sessionManager: ctx.sessionManager,
        database: ctx.db,
        checkInput: async (sessionId, input) => {
          assertInputPolicyAllowed(
            await enforceInputPolicyPreflight(ctx, sessionId, {
              kind: "text",
              input,
              newline: true,
            })
          );
        },
      });

      activeWorkflowRunners.set(executionId, runner);

      // Run in background - don't await
      runner
        .start(workflow.definition, executionId, variables)
        .then(() => {
          void trackExecutionLifecycle(executionId, runner);
        })
        .catch((error) => {
          console.error(`Workflow execution ${executionId} failed:`, error);
          workflowDb.updateExecution(executionId, {
            status: "failed",
            errorMessage: error instanceof Error ? error.message : String(error),
          });
          activeWorkflowRunners.delete(executionId);
        });
    }

    return Response.json(
      {
        executionId,
        status: "pending",
      },
      { status: 202 }
    );
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Unknown error" },
      { status: 500 }
    );
  }
}

/**
 * GET /workflows/:id/executions - List executions for a workflow
 */
export async function handleListExecutions(
  req: Request,
  ctx: RouteContext,
  workflowId: string
): Promise<Response> {
  try {
    const workflowDb = createWorkflowDb(ctx.db);

    // Parse query parameters
    const url = new URL(req.url);
    const statusParam = url.searchParams.get("status");
    const limitParam = url.searchParams.get("limit");

    const options: any = {};

    if (statusParam !== null) {
      if (!VALID_WORKFLOW_EXECUTION_STATUSES.has(statusParam as WorkflowExecutionStatus)) {
        return Response.json(
          {
            error:
              "Invalid status query parameter. Must be one of: pending, running, completed, failed, cancelled",
          },
          { status: 422 }
        );
      }
      options.status = statusParam;
    }

    if (limitParam !== null) {
      if (!/^\d+$/.test(limitParam)) {
        return Response.json(
          { error: "Invalid limit query parameter. Must be a positive integer" },
          { status: 422 }
        );
      }
      const parsedLimit = Number.parseInt(limitParam, 10);
      if (!Number.isInteger(parsedLimit) || parsedLimit <= 0) {
        return Response.json(
          { error: "Invalid limit query parameter. Must be a positive integer" },
          { status: 422 }
        );
      }
      options.limit = parsedLimit;
    }

    const executions = workflowDb.listExecutions(workflowId, options);

    return Response.json({ executions });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Unknown error" },
      { status: 500 }
    );
  }
}

/**
 * GET /workflows/:id/executions/:execId - Get execution status
 */
export async function handleGetExecution(
  _req: Request,
  ctx: RouteContext,
  workflowId: string,
  executionId: string
): Promise<Response> {
  return getExecutionWithSteps(ctx, executionId, workflowId);
}

/**
 * GET /workflows/executions/:execId - Get execution status by execution ID
 */
export async function handleGetExecutionById(
  _req: Request,
  ctx: RouteContext,
  executionId: string
): Promise<Response> {
  return getExecutionWithSteps(ctx, executionId);
}

/**
 * POST /workflows/:id/executions/:execId/cancel - Cancel execution
 */
export async function handleCancelExecution(
  _req: Request,
  ctx: RouteContext,
  workflowId: string,
  executionId: string
): Promise<Response> {
  return cancelExecutionById(ctx, executionId, workflowId);
}

/**
 * POST /workflows/executions/:execId/cancel - Cancel execution by execution ID
 */
export async function handleCancelExecutionById(
  _req: Request,
  ctx: RouteContext,
  executionId: string
): Promise<Response> {
  return cancelExecutionById(ctx, executionId);
}
