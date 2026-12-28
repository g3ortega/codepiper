import { type LaunchModel, launchModelError, modelLabel } from "@codepiper/core/src/launchModel";
import { dump, JSON_SCHEMA, load, YAMLException } from "js-yaml";
import type { Workflow } from "@/types/api";

export type WorkflowFormat = "yaml" | "json";

export const starterDefinition = {
  name: "First workflow",
  steps: [{ name: "greet", type: "log", message: "Hello from CodePiper" }],
};

export function isWorkflowId(id: string) {
  return id !== "executions" && /^[a-zA-Z0-9_-]+$/.test(id);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function formatDefinition(definition: Record<string, unknown>, format: WorkflowFormat) {
  return format === "json"
    ? JSON.stringify(definition, null, 2)
    : dump(definition, { schema: JSON_SCHEMA, lineWidth: -1 });
}

interface SourceText {
  text: string;
  format: WorkflowFormat;
}

export interface DefinitionSource extends SourceText {
  original?: SourceText;
  converted?: string;
}

export function convertDefinition({
  text,
  format,
  original,
  converted,
}: DefinitionSource): DefinitionSource {
  if (original && text === converted) return original;
  const next = format === "yaml" ? "json" : "yaml";
  const result = formatDefinition(parseDefinition(text, format), next);
  return { format: next, text: result, original: { text, format }, converted: result };
}

export function parseDefinition(text: string, format: WorkflowFormat) {
  let definition: unknown;
  try {
    definition = format === "json" ? JSON.parse(text) : load(text, { schema: JSON_SCHEMA });
  } catch (error) {
    if (error instanceof YAMLException && error.mark) {
      throw new Error(
        `Check the YAML at line ${error.mark.line + 1}, column ${error.mark.column + 1}.`
      );
    }
    throw new Error(`Check the ${format.toUpperCase()} syntax.`);
  }
  if (!isObject(definition)) throw new Error("Enter one workflow definition as an object.");

  return checkSerializable(definition);
}

function checkSerializable(input: Record<string, unknown>) {
  // The daemon accepts JSON. Shared or recursive YAML references can expand during conversion.
  const seen = new WeakSet<object>();
  JSON.stringify(input, (_, value) => {
    if (value && typeof value === "object") {
      if (seen.has(value)) throw new Error("Replace YAML aliases with their values.");
      seen.add(value);
    }
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new Error("Use only finite numbers.");
    }
    return value;
  });
  return input;
}

export function workflowPayload(
  id: string,
  text: string,
  format: WorkflowFormat,
  workflows: Workflow[]
) {
  if (id === "executions")
    throw new Error("The workflow ID executions is reserved for run history.");
  if (!isWorkflowId(id)) {
    throw new Error("Use only letters, numbers, underscores and hyphens in the workflow ID.");
  }
  if (workflows.some((workflow) => workflow.id === id)) {
    throw new Error("This workflow ID is already in use. Choose another ID.");
  }

  const { definition, name, description } = inspectDefinition(text, format);
  return { id, name, description, definition };
}

export function inspectDefinition(text: string, format: WorkflowFormat) {
  const definition = parseDefinition(text, format);
  const { name, description, steps } = definition;
  if (typeof name !== "string" || !name.trim()) throw new Error("Give the workflow a name.");
  if (description !== undefined && typeof description !== "string") {
    throw new Error("Use text for the workflow description.");
  }
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error("Add at least one step to the steps list.");
  }
  const plan = workflowPlan(steps);
  const names = new Set<string>();
  for (const [index, step] of plan.entries()) {
    if (names.has(step.name))
      throw new Error(`Step ${index + 1} repeats the name “${step.name}”. Choose another name.`);
    names.add(step.name);
  }
  return { definition, name, description, plan };
}

export function parseVariables(text: string) {
  let variables: unknown;
  try {
    variables = JSON.parse(text.trim() || "{}");
  } catch {
    throw new Error("Check the JSON syntax in the run variables.");
  }
  if (!isObject(variables)) throw new Error("Enter run variables as a JSON object.");
  return checkSerializable(variables);
}

export interface PlannedStep {
  name: string;
  kind: string;
  branches: { label: string; steps: PlannedStep[] }[];
}

export function workflowPlan(steps: unknown): PlannedStep[] {
  if (!Array.isArray(steps)) throw new Error("Each branch needs a list of steps.");
  return steps.map((step, index) => {
    if (
      !isObject(step) ||
      typeof step.name !== "string" ||
      !step.name.trim() ||
      typeof step.type !== "string"
    ) {
      throw new Error(`Step ${index + 1} needs a name and a type.`);
    }
    const branches: PlannedStep["branches"] = [];
    let kind = step.type;
    switch (step.type) {
      case "session": {
        const provider = typeof step.provider === "string" ? step.provider : "";
        const choice = step as LaunchModel;
        if (
          step.args !== undefined &&
          !(Array.isArray(step.args) && step.args.every((arg) => typeof arg === "string"))
        )
          throw new Error(`${step.name} needs a list of text arguments.`);
        const problem = launchModelError(provider, choice, step.args);
        if (problem) throw new Error(`${step.name} — ${problem}`);
        if (isObject(step.extract)) {
          for (const [name, config] of Object.entries(step.extract)) {
            if (!(isObject(config) && ["regex", "jsonpath"].includes(String(config.type))))
              throw new Error(`${step.name} — choose regex or jsonpath for ${name}.`);
          }
        }
        kind = ["Session", provider, modelLabel(choice)].filter(Boolean).join(" · ");
        break;
      }
      case "if":
        kind = "Condition";
        branches.push({ label: "Then", steps: workflowPlan(step.then) });
        if (step.else !== undefined)
          branches.push({ label: "Else", steps: workflowPlan(step.else) });
        break;
      case "parallel": {
        const waitFor = step.waitFor ?? step.wait_for;
        kind =
          waitFor === "none"
            ? "Parallel · continue immediately"
            : waitFor === "any"
              ? "Parallel · wait for one"
              : "Parallel · wait for all";
        branches.push({ label: "In parallel", steps: workflowPlan(step.steps) });
        break;
      }
      case "foreach":
        kind = "Loop";
        branches.push({ label: "For each item", steps: workflowPlan([step.step]) });
        break;
      case "log":
        kind = "Log";
        break;
      default:
        throw new Error(
          `Step ${index + 1} has an unknown type. Use session, if, parallel, foreach or log.`
        );
    }
    return { name: step.name, kind, branches };
  });
}

export function workflowError(error: unknown, fallback: string) {
  if (!isObject(error)) return fallback;
  if (error.status === 409) return "This workflow ID is already in use. Choose another ID.";
  if (isObject(error.response) && Array.isArray(error.response.validationErrors)) {
    const messages = error.response.validationErrors
      .filter((item) => typeof item?.message === "string")
      .map((item) => (item.path ? `${item.path} — ${item.message}` : item.message));
    if (messages.length) return messages.join("\n");
  }
  if (error instanceof Error && !("status" in error)) return error.message;
  return fallback;
}
