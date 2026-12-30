import { isRecord } from "@codepiper/core/src/isRecord";
import { type LaunchModel, launchModelError, modelLabel } from "@codepiper/core/src/launchModel";
import { dump, load, YAMLException } from "js-yaml";
import type { WorkflowSource } from "@/types/api";

export const starterDefinition = {
  name: "First workflow",
  steps: [{ name: "greet", type: "log", message: "Hello from CodePiper" }],
};

export function isWorkflowId(id: string) {
  return id !== "executions" && /^[a-zA-Z0-9_-]+$/.test(id);
}

export function formatDefinition(
  definition: Record<string, unknown>,
  format: WorkflowSource["format"]
) {
  return format === "json"
    ? JSON.stringify(definition, null, 2)
    : dump(definition, { lineWidth: -1 });
}

export interface DefinitionSource extends WorkflowSource {
  original?: WorkflowSource;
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

export function parseDefinition(text: string, format: WorkflowSource["format"]) {
  let definition: unknown;
  try {
    definition = format === "json" ? JSON.parse(text) : load(text);
  } catch (error) {
    if (error instanceof YAMLException && error.mark) {
      throw new Error(
        `Check the YAML at line ${error.mark.line + 1}, column ${error.mark.column + 1}.`
      );
    }
    throw new Error(`Check the ${format.toUpperCase()} syntax.`);
  }
  if (!isRecord(definition)) throw new Error("Enter one workflow definition as an object.");

  return checkSerializable(definition);
}

function checkSerializable(input: Record<string, unknown>) {
  // The daemon keeps JSON. A few YAML aliases can stand for a very large definition.
  let count = 0;
  JSON.stringify(input, (_, value) => {
    if (++count > 100_000) throw new Error("This definition is too large.");
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new Error("Use only finite numbers.");
    }
    return value;
  });
  return input;
}

export function parseVariables(text: string) {
  let variables: unknown;
  try {
    variables = JSON.parse(text.trim() || "{}");
  } catch {
    throw new Error("Check the JSON syntax in the run variables.");
  }
  if (!isRecord(variables)) throw new Error("Enter run variables as a JSON object.");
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
      !isRecord(step) ||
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
        if (isRecord(step.extract)) {
          for (const [name, config] of Object.entries(step.extract)) {
            if (!(isRecord(config) && ["regex", "jsonpath"].includes(String(config.type))))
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
  if (!isRecord(error)) return fallback;
  if (error.status === 409) return "This workflow ID is already in use. Choose another ID.";
  if (isRecord(error.response) && Array.isArray(error.response.validationErrors)) {
    const messages = error.response.validationErrors
      .filter((item) => typeof item?.message === "string")
      .map(({ line, path, message }) =>
        line ? `Line ${line} — ${message}` : path ? `${path} — ${message}` : message
      );
    if (messages.length) return messages.join("\n");
  }
  if (error instanceof Error && !("status" in error)) return error.message;
  return fallback;
}
