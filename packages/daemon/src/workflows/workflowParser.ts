/**
 * Workflow Parser
 *
 * Parses workflow definitions from YAML/JSON
 */

import * as yaml from "js-yaml";
import type { WorkflowDefinition } from "./workflowTypes";

/**
 * Parse a workflow definition from JSON string
 *
 * @param json - JSON string containing workflow definition
 * @returns Parsed workflow or null if invalid
 */
export function parseWorkflow(json: string): WorkflowDefinition | null {
  try {
    const data = JSON.parse(json);
    return validateAndNormalizeWorkflow(data);
  } catch {
    return null;
  }
}

/**
 * Parse a workflow definition from YAML string
 *
 * @param yamlString - YAML string containing workflow definition
 * @returns Parsed workflow or null if invalid
 */
export function parseWorkflowFromYaml(yamlString: string): WorkflowDefinition | null {
  try {
    const data = yaml.load(yamlString);
    return validateAndNormalizeWorkflow(data);
  } catch {
    return null;
  }
}

/**
 * Validate and normalize workflow data
 *
 * Ensures the parsed data conforms to WorkflowDefinition interface
 */
function validateAndNormalizeWorkflow(data: unknown): WorkflowDefinition | null {
  if (!data || typeof data !== "object") {
    return null;
  }

  const obj = data as Record<string, unknown>;

  if (typeof obj.name !== "string" || !obj.name) {
    return null;
  }

  if (!Array.isArray(obj.steps)) {
    return null;
  }

  const workflow: WorkflowDefinition = {
    name: obj.name,
    steps: normalizeWorkflowSteps(obj.steps),
  };

  if (typeof obj.description === "string") {
    workflow.description = obj.description;
  }

  return workflow;
}

function normalizeWorkflowSteps(steps: unknown[]): any[] {
  return steps.map((step) => normalizeWorkflowStep(step));
}

function normalizeWorkflowStep(step: unknown): any {
  if (!step || typeof step !== "object" || Array.isArray(step)) {
    return step;
  }

  const normalized: Record<string, any> = { ...(step as Record<string, unknown>) };

  // Accept snake_case alias used by built-in YAML examples.
  if (normalized.waitFor === undefined && normalized.wait_for !== undefined) {
    normalized.waitFor = normalized.wait_for;
  }

  if (normalized.type === "parallel" && Array.isArray(normalized.steps)) {
    normalized.steps = normalizeWorkflowSteps(normalized.steps);
  }

  if (normalized.type === "if") {
    if (Array.isArray(normalized.then)) {
      // biome-ignore lint/suspicious/noThenProperty: Workflow DSL uses "then" for conditional branches.
      normalized.then = normalizeWorkflowSteps(normalized.then);
    }

    if (Array.isArray(normalized.else)) {
      normalized.else = normalizeWorkflowSteps(normalized.else);
    }
  }

  if (normalized.type === "foreach" && normalized.step) {
    normalized.step = normalizeWorkflowStep(normalized.step);
  }

  return normalized;
}
