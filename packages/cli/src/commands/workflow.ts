import { readFileSync } from "node:fs";
import { terminalJson } from "../../../core/src/history";
import {
  daemonFetch,
  daemonJson,
  daemonPost,
  getSocketPath,
  readErrorJson,
  readJson,
  responseErrorMessage,
} from "../lib/api";
import { commandValue, socketPositionals } from "../lib/args";
import { terminalText } from "../lib/format";
import { findRecord } from "../lib/records";

export interface WorkflowCreateOptions {
  file: string;
  id?: string;
  socket: string;
}

export interface WorkflowListOptions {
  socket: string;
}

export interface WorkflowShowOptions {
  workflowId: string;
  socket: string;
}

export interface WorkflowRunOptions {
  workflowId: string;
  variables: Record<string, string>;
  socket: string;
}

export interface WorkflowStatusOptions {
  executionId: string;
  socket: string;
}

export interface WorkflowCancelOptions {
  executionId: string;
  socket: string;
}

export interface WorkflowLogsOptions {
  executionId: string;
  follow: boolean;
  socket: string;
}

interface WorkflowExecutionView {
  execution: {
    id: string;
    status: string;
  };
  steps?: Array<{
    stepName: string;
    status: string;
    startedAt?: string;
    completedAt?: string;
    result?: unknown;
    errorMessage?: string;
  }>;
}

interface WorkflowSummary {
  id: string;
  name: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
  definition: {
    steps?: unknown[];
    [key: string]: unknown;
  };
  source?: { text: string };
}

interface WorkflowListResponse {
  workflows: WorkflowSummary[];
}

interface WorkflowShowResponse {
  workflow: WorkflowSummary;
}

interface WorkflowCreateResponse {
  workflow: {
    id: string;
    name: string;
    description?: string;
  };
}

interface WorkflowRunResponse {
  executionId: string;
  status: string;
}

interface WorkflowStatusResponse {
  execution: {
    id: string;
    workflowId: string;
    status: string;
    startedAt: string;
    completedAt?: string;
    errorMessage?: string;
  };
  steps?: Array<{
    stepName: string;
    status: string;
    sessionId?: string;
    errorMessage?: string;
  }>;
}

interface WorkflowValidationError {
  message?: string;
  path?: string;
  line?: number;
}

export function parseWorkflowCreateOptions(args: string[]): WorkflowCreateOptions {
  let file: string | undefined;
  let id: string | undefined;
  let socket = getSocketPath();

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) {
      continue;
    }

    if (arg === "--socket" || arg === "-s") {
      socket = commandValue(args, i, arg);
      i++;
    } else if (arg === "--id") {
      id = commandValue(args, i, arg);
      i++;
    } else if (arg.startsWith("-")) {
      throw new Error("Unknown option. Check workflow --help.");
    } else if (file !== undefined) {
      throw new Error("Unexpected argument. Check workflow --help.");
    } else {
      file = arg;
    }
  }

  if (!file) {
    throw new Error("file path is required");
  }

  const options: WorkflowCreateOptions = {
    file,
    socket,
  };
  if (id !== undefined) {
    options.id = id;
  }

  return options;
}

export function parseWorkflowListOptions(args: string[]): WorkflowListOptions {
  const { socket, positionals } = socketPositionals(args);
  if (positionals.length) throw new Error("workflow list takes no positional arguments.");
  return { socket };
}

export function parseWorkflowShowOptions(args: string[]): WorkflowShowOptions {
  const { socket, positionals } = socketPositionals(args);
  const [workflowId] = positionals;
  if (!workflowId) throw new Error("workflow ID is required");
  if (positionals.length > 1) throw new Error("Expected a single workflow ID.");
  return { socket, workflowId };
}

export function parseWorkflowRunOptions(args: string[]): WorkflowRunOptions {
  let workflowId: string | undefined;
  let socket = getSocketPath();
  const variables: Record<string, string> = {};

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) {
      continue;
    }

    if (arg === "--socket" || arg === "-s") {
      socket = commandValue(args, i, arg);
      i++;
    } else if (arg === "--var" || arg === "-v") {
      const varArg = commandValue(args, i, arg);
      i++;
      const match = varArg.match(/^([^=]+)=(.*)$/);
      if (!match) {
        throw new Error("Invalid variable format. Expected KEY=VALUE");
      }
      const key = match[1];
      const value = match[2];
      if (key === undefined || value === undefined) {
        throw new Error("Invalid variable format. Expected KEY=VALUE");
      }
      variables[key] = value;
    } else if (arg.startsWith("-")) {
      throw new Error("Unknown option. Check workflow --help.");
    } else if (workflowId !== undefined) {
      throw new Error("Unexpected argument. Check workflow --help.");
    } else {
      workflowId = arg;
    }
  }

  if (!workflowId) {
    throw new Error("workflow ID is required");
  }

  return { workflowId, variables, socket };
}

export function parseWorkflowStatusOptions(args: string[]): WorkflowStatusOptions {
  const { socket, positionals } = socketPositionals(args);
  const [executionId] = positionals;
  if (!executionId) throw new Error("execution ID is required");
  if (positionals.length > 1) throw new Error("Expected a single execution ID.");
  return { socket, executionId };
}

export function parseWorkflowCancelOptions(args: string[]): WorkflowCancelOptions {
  return parseWorkflowStatusOptions(args);
}

export function parseWorkflowLogsOptions(args: string[]): WorkflowLogsOptions {
  let executionId: string | undefined;
  let socket = getSocketPath();
  let follow = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) {
      continue;
    }

    if (arg === "--socket" || arg === "-s") {
      socket = commandValue(args, i, arg);
      i++;
    } else if (arg === "--follow" || arg === "-f") {
      follow = true;
    } else if (arg.startsWith("-")) {
      throw new Error("Unknown option. Check workflow --help.");
    } else if (executionId !== undefined) {
      throw new Error("Unexpected argument. Check workflow --help.");
    } else {
      executionId = arg;
    }
  }

  if (!executionId) {
    throw new Error("execution ID is required");
  }

  return { executionId, follow, socket };
}

export async function createWorkflow(options: WorkflowCreateOptions): Promise<void> {
  const format = /\.ya?ml$/.test(options.file)
    ? "yaml"
    : options.file.endsWith(".json")
      ? "json"
      : undefined;
  if (!format) throw new Error("File must be .yaml, .yml, or .json");
  const text = readFileSync(options.file, "utf-8");
  const id = options.id ?? crypto.randomUUID();

  const response = await daemonFetch("/workflows", {
    socket: options.socket,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, name: "Unnamed Workflow", source: { text, format } }),
    acceptedStatus: 422,
  }).catch((error) => {
    if (!error.code) throw error;
    throw new Error(
      `The daemon did not answer, so the workflow may be saved already. Run this again with --id ${id} to avoid a second copy.`
    );
  });

  if (!response.ok) {
    const errorData = await readErrorJson(response);
    const validationErrors = Array.isArray(errorData.validationErrors)
      ? (errorData.validationErrors as WorkflowValidationError[])
      : [];

    if (validationErrors.length > 0) {
      const details = validationErrors
        .map(({ line, path, message }) => {
          const place = [line && `line ${line}`, path].filter(Boolean).join(", ");
          return `- ${place && `${place}: `}${message ?? "Unknown validation error"}`;
        })
        .join("\n");
      throw new Error(`Workflow validation failed:\n${details}`);
    }

    throw new Error(responseErrorMessage(response, errorData));
  }

  const data = await readJson<WorkflowCreateResponse>(response);
  console.log(`Workflow created: ${data.workflow.id}`);
  console.log(`Name: ${data.workflow.name}`);
  if (data.workflow.description) {
    console.log(`Description: ${data.workflow.description}`);
  }
}

export async function listWorkflows(options: WorkflowListOptions): Promise<void> {
  const data = await daemonJson<WorkflowListResponse>("/workflows", { socket: options.socket });

  if (data.workflows.length === 0) {
    console.log("No workflows found");
    return;
  }

  console.log(`Found ${data.workflows.length} workflow(s):\n`);

  for (const workflow of data.workflows) {
    console.log(`ID: ${workflow.id}`);
    console.log(`Name: ${workflow.name}`);
    if (workflow.description) {
      console.log(`Description: ${workflow.description}`);
    }
    console.log(`Created: ${new Date(workflow.createdAt).toLocaleString()}`);
    console.log(`Steps: ${workflow.definition.steps?.length ?? 0}`);
    console.log("");
  }
}

export async function showWorkflow(options: WorkflowShowOptions): Promise<void> {
  const id = await findRecord("workflow", options.workflowId, options.socket);
  const data = await daemonJson<WorkflowShowResponse>(`/workflows/${encodeURIComponent(id)}`, {
    socket: options.socket,
  });

  console.log(`ID: ${data.workflow.id}`);
  console.log(`Name: ${data.workflow.name}`);
  if (data.workflow.description) {
    console.log(`Description: ${data.workflow.description}`);
  }
  console.log(`Created: ${new Date(data.workflow.createdAt).toLocaleString()}`);
  console.log(`Updated: ${new Date(data.workflow.updatedAt).toLocaleString()}`);
  console.log("\nDefinition:");
  console.log(data.workflow.source?.text ?? JSON.stringify(data.workflow.definition, null, 2));
}

export async function runWorkflow(options: WorkflowRunOptions): Promise<void> {
  const id = await findRecord("workflow", options.workflowId, options.socket);
  const data = await daemonPost<WorkflowRunResponse>(
    `/workflows/${encodeURIComponent(id)}/execute`,
    { variables: options.variables },
    { socket: options.socket }
  );

  console.log(`Workflow execution started: ${data.executionId}`);
  console.log(`Status: ${data.status}`);
  console.log("\nUse 'codepiper workflow status <executionId>' to check progress");
}

export async function getWorkflowStatus(options: WorkflowStatusOptions): Promise<void> {
  const data = await daemonJson<WorkflowStatusResponse>(
    `/workflows/executions/${options.executionId}`,
    { socket: options.socket }
  );

  console.log(`Execution ID: ${data.execution.id}`);
  console.log(`Workflow ID: ${data.execution.workflowId}`);
  console.log(`Status: ${data.execution.status}`);
  console.log(`Started: ${new Date(data.execution.startedAt).toLocaleString()}`);

  if (data.execution.completedAt) {
    console.log(`Completed: ${new Date(data.execution.completedAt).toLocaleString()}`);
  }

  if (data.execution.errorMessage) {
    console.log(`Error: ${terminalText(data.execution.errorMessage)}`);
  }

  if (data.steps && data.steps.length > 0) {
    console.log("\nSteps:");
    for (const step of data.steps) {
      console.log(`  - ${step.stepName}: ${step.status}`);
      if (step.sessionId) {
        console.log(`    Session: ${step.sessionId}`);
      }
      if (step.errorMessage) {
        console.log(`    Error: ${terminalText(step.errorMessage)}`);
      }
    }
  }
}

export async function cancelWorkflow(options: WorkflowCancelOptions): Promise<void> {
  await daemonPost(`/workflows/executions/${options.executionId}/cancel`, undefined, {
    socket: options.socket,
  });

  console.log(`Workflow execution cancelled: ${options.executionId}`);
}

export async function showWorkflowLogs(options: WorkflowLogsOptions): Promise<void> {
  const data = await fetchWorkflowExecution(options.executionId, options.socket);
  printWorkflowExecution(data);

  if (options.follow && !isTerminalExecutionStatus(data.execution.status)) {
    console.log("Following execution updates... Press Ctrl+C to stop.\n");
    await followWorkflowLogs(options, data);
  }
}

function fetchWorkflowExecution(executionId: string, socket: string) {
  return daemonJson<WorkflowExecutionView>(`/workflows/executions/${executionId}`, { socket });
}

function printWorkflowExecution(data: WorkflowExecutionView): void {
  console.log(`Execution: ${data.execution.id}`);
  console.log(`Status: ${data.execution.status}`);
  console.log("");

  if (data.steps && data.steps.length > 0) {
    for (const step of data.steps) {
      console.log(`[${step.stepName}] ${step.status}`);
      if (step.startedAt) {
        console.log(`  Started: ${new Date(step.startedAt).toLocaleString()}`);
      }
      if (step.completedAt) {
        console.log(`  Completed: ${new Date(step.completedAt).toLocaleString()}`);
      }
      if (step.result !== undefined) {
        console.log(`  Result: ${terminalJson(step.result)}`);
      }
      if (step.errorMessage) {
        console.log(`  Error: ${terminalText(step.errorMessage)}`);
      }
      console.log("");
    }
  } else {
    console.log("No steps executed yet");
  }
}

function isTerminalExecutionStatus(status: string): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

function serializeExecutionView(data: WorkflowExecutionView): string {
  return JSON.stringify({
    status: data.execution.status,
    steps: (data.steps || []).map((step) => ({
      stepName: step.stepName,
      status: step.status,
      startedAt: step.startedAt,
      completedAt: step.completedAt,
      result: step.result,
      errorMessage: step.errorMessage,
    })),
  });
}

function getWorkflowFollowPollMs(): number {
  const raw = process.env.CODEPIPER_WORKFLOW_LOG_POLL_MS;
  if (!raw) return 1000;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1000;
}

async function followWorkflowLogs(
  options: WorkflowLogsOptions,
  initialData: WorkflowExecutionView
): Promise<void> {
  let stopping = false;
  let lastSnapshot = serializeExecutionView(initialData);
  const pollMs = getWorkflowFollowPollMs();

  const sigintHandler = () => {
    if (!stopping) {
      stopping = true;
      console.log("\nStopping...");
    }
  };

  process.on("SIGINT", sigintHandler);

  try {
    while (!stopping) {
      await new Promise((resolve) => setTimeout(resolve, pollMs));
      if (stopping) {
        break;
      }

      const current = await fetchWorkflowExecution(options.executionId, options.socket);
      const snapshot = serializeExecutionView(current);
      if (snapshot !== lastSnapshot) {
        console.log("");
        printWorkflowExecution(current);
        lastSnapshot = snapshot;
      }

      if (isTerminalExecutionStatus(current.execution.status)) {
        break;
      }
    }
  } finally {
    process.off("SIGINT", sigintHandler);
  }
}

export async function runWorkflowCommand(args: string[]): Promise<void> {
  if (args.length === 0) {
    throw new Error("workflow subcommand required (create, list, show, run, status, cancel, logs)");
  }

  const subcommand = args[0];
  const subArgs = args.slice(1);

  switch (subcommand) {
    case "create":
      return createWorkflow(parseWorkflowCreateOptions(subArgs));
    case "list":
      return listWorkflows(parseWorkflowListOptions(subArgs));
    case "show":
      return showWorkflow(parseWorkflowShowOptions(subArgs));
    case "run":
      return runWorkflow(parseWorkflowRunOptions(subArgs));
    case "status":
      return getWorkflowStatus(parseWorkflowStatusOptions(subArgs));
    case "cancel":
      return cancelWorkflow(parseWorkflowCancelOptions(subArgs));
    case "logs":
      return showWorkflowLogs(parseWorkflowLogsOptions(subArgs));
    default:
      throw new Error(`Unknown workflow subcommand: ${subcommand}`);
  }
}
