import { EVENT_ID, getScalarValue, load, parseEvents, YAMLException } from "js-yaml";
import type { WorkflowDefinition, WorkflowValidationError } from "./workflowTypes";

/** The text that a person wrote, with its comments and layout. */
export interface WorkflowSource {
  text: string;
  format: "yaml" | "json";
}

const VALUE_LIMIT = 100_000;

export function readSource({ text, format }: WorkflowSource): unknown {
  const value = format === "json" ? JSON.parse(text) : load(text);
  // A few YAML aliases can stand for a very large definition.
  let count = 0;
  JSON.stringify(value, (_, item) => {
    if (++count > VALUE_LIMIT) throw new Error("This definition is too large.");
    return item;
  });
  return value;
}

export function syntaxError({ text, format }: WorkflowSource, error: unknown) {
  let cause = error;
  if (format === "json") {
    // JSON is also YAML, and only the YAML reader says where it stopped.
    try {
      load(text);
    } catch (error) {
      cause = error;
    }
  }
  const { reason, mark } = cause instanceof YAMLException ? cause : {};
  const detail = reason ?? (error instanceof Error ? error.message : String(error));
  return {
    message: `Check the ${format.toUpperCase()}: ${detail.replace(/\.$/, "")}.`,
    ...(mark && { line: mark.line + 1 }),
  };
}

/** Where each value starts in the text, by a path such as `steps[0].cwd`. */
function offsets(text: string) {
  const found = new Map<string, number>();
  const events = parseEvents(text, {});
  let next = 1; // After the start of the document
  const read = (path: string) => {
    const event = events[next++];
    if (event?.type === EVENT_ID.SEQUENCE) {
      for (let index = 0; events[next]?.type !== EVENT_ID.POP; index++) {
        const item = events[next];
        const child = `${path}[${index}]`;
        if (item && "start" in item) found.set(child, item.start);
        read(child);
      }
      next++;
    } else if (event?.type === EVENT_ID.MAPPING) {
      while (events[next]?.type !== EVENT_ID.POP) {
        const key = events[next];
        const name = key?.type === EVENT_ID.SCALAR ? getScalarValue(text, key) : "";
        const child = path ? `${path}.${name}` : name;
        if (key?.type === EVENT_ID.SCALAR) found.set(child, key.valueStart);
        read(""); // The key itself
        read(child);
      }
      next++;
    }
  };
  read("");
  return found;
}

/** Adds the line of each error. When a field is missing, that is the line of its step. */
export function withLines(
  { text }: WorkflowSource,
  steps: WorkflowDefinition["steps"],
  errors: WorkflowValidationError[]
): WorkflowValidationError[] {
  let found: Map<string, number>;
  try {
    found = offsets(text);
  } catch {
    return errors; // JSON can be nested deeper than the YAML reader goes.
  }
  return errors.map((error) => {
    let path = error.path ?? "";
    const index = steps
      .map((step) =>
        path === "steps"
          ? step?.name === error.stepName
          : `${path}.`.startsWith(`steps.${step?.name}.`)
      )
      .lastIndexOf(true);
    const step = steps[index];
    if (step?.name) path = `steps[${index}]${path.slice(`steps.${step.name}`.length)}`;
    while (path && !found.has(path))
      path = path.slice(0, Math.max(0, path.lastIndexOf("."), path.lastIndexOf("[")));
    if (!path) return error;
    return { ...error, line: text.slice(0, found.get(path)).split("\n").length };
  });
}
