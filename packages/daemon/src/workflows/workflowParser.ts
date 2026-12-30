import { isRecord } from "../../../core";
import { readSource } from "./workflowSource";
import type { WorkflowDefinition } from "./workflowTypes";

/** Returns null when the JSON is not a workflow with a name and a list of steps. */
export function parseWorkflow(json: string): WorkflowDefinition | null {
  try {
    return validateAndNormalizeWorkflow(JSON.parse(json));
  } catch {
    return null;
  }
}

/** For the shipped examples and guides, whose tests read them with the parser of the routes. */
export function parseWorkflowFromYaml(text: string): WorkflowDefinition | null {
  return parseWorkflow(JSON.stringify(readSource({ text, format: "yaml" })));
}

function validateAndNormalizeWorkflow(data: unknown): WorkflowDefinition | null {
  if (!isRecord(data) || typeof data.name !== "string" || !data.name) return null;
  if (!Array.isArray(data.steps)) return null;

  const workflow: WorkflowDefinition = {
    name: data.name,
    steps: data.steps.map(normalizeWorkflowStep),
  };

  if (typeof data.description === "string") {
    workflow.description = data.description;
  }

  return workflow;
}

function normalizeWorkflowStep(step: unknown): any {
  if (!isRecord(step)) return step;

  const normalized: Record<string, any> = { ...step };

  // Accept snake_case alias used by built-in YAML examples.
  if (normalized.waitFor === undefined && normalized.wait_for !== undefined) {
    normalized.waitFor = normalized.wait_for;
  }

  if (normalized.type === "parallel" && Array.isArray(normalized.steps)) {
    normalized.steps = normalized.steps.map(normalizeWorkflowStep);
  }

  if (normalized.type === "if") {
    if (Array.isArray(normalized.then)) {
      // biome-ignore lint/suspicious/noThenProperty: Workflow DSL uses "then" for conditional branches.
      normalized.then = normalized.then.map(normalizeWorkflowStep);
    }

    if (Array.isArray(normalized.else)) {
      normalized.else = normalized.else.map(normalizeWorkflowStep);
    }
  }

  if (normalized.type === "foreach" && normalized.step) {
    normalized.step = normalizeWorkflowStep(normalized.step);
  }

  return normalized;
}
