import { isRecord } from "../../../core";
import { launchModelError } from "../../../core/src/launchModel";
import {
  getProviderDefinition,
  isProviderId,
  listProviderDefinitions,
} from "../providers/registry";
import { ContextManager } from "./contextManager";
import type {
  ConditionalStep,
  ExtractConfig,
  LogStep,
  LoopStep,
  ParallelStep,
  SessionStep,
  WaitCondition,
  WorkflowDefinition,
  WorkflowStep,
  WorkflowValidationError,
} from "./workflowTypes";

const VALID_PROVIDERS = listProviderDefinitions()
  .filter((provider) => !provider.capabilities.interactiveOnly)
  .map((provider) => provider.id);
const VALID_WAIT_TYPES = ["idle_prompt", "permission_prompt", "stop", "event", "timeout"];
const VALID_EXTRACT_TYPES = ["regex", "jsonpath"];
const VALID_ERROR_STRATEGIES = ["continue", "fail", "retry"];
const WAIT_TYPES_REQUIRING_HOOKS = new Set<WaitCondition["type"]>([
  "idle_prompt",
  "permission_prompt",
  "stop",
  "event",
]);

export function validateWorkflow(workflow: WorkflowDefinition): WorkflowValidationError[] {
  const errors: WorkflowValidationError[] = [];

  if (!workflow.steps || workflow.steps.length === 0) {
    errors.push({
      message: "Workflow must have at least one step",
      path: "steps",
    });
    return errors;
  }
  const malformed = shapeErrors(workflow.steps, "steps");
  if (malformed.length) return malformed;

  const stepNames = new Set<string>();
  const duplicates = new Set<string>();

  for (const step of workflow.steps) {
    if (stepNames.has(step.name)) {
      duplicates.add(step.name);
    }
    stepNames.add(step.name);
  }

  for (const name of duplicates) {
    errors.push({
      message: `Duplicate step name: ${name}`,
      path: "steps",
      stepName: name,
    });
  }
  // The other errors name their step, so two steps with one name would share them.
  if (errors.length) return errors;

  for (const step of workflow.steps) {
    errors.push(...validateStep(step, `steps.${step.name}`));
  }

  errors.push(...findEarlyReferences(workflow.steps));

  return errors;
}

/** Lists of named steps, at every level. The other checks rely on it. */
function shapeErrors(steps: unknown, path: string): WorkflowValidationError[] {
  if (!Array.isArray(steps)) return [{ message: "Use a list of steps.", path }];
  return steps.flatMap((step, index) => stepShapeErrors(step, `${path}[${index}]`));
}

function stepShapeErrors(step: unknown, path: string): WorkflowValidationError[] {
  if (!isRecord(step) || typeof step.name !== "string" || !step.name.trim())
    return [{ message: "Each step needs a name and a type.", path }];
  const lists = step.type === "if" ? ["then", "else"] : step.type === "parallel" ? ["steps"] : [];
  const errors = lists.flatMap((key) =>
    step[key] === undefined ? [] : shapeErrors(step[key], `${path}.${key}`)
  );
  if (step.type === "foreach" && step.step !== undefined)
    errors.push(...stepShapeErrors(step.step, `${path}.step`));
  return errors;
}

/** The errors of one step, in the order in which they are added. */
function issues(stepName: string) {
  const errors: WorkflowValidationError[] = [];
  const add = (message: string, path: string) => errors.push({ message, path, stepName });
  return { errors, add };
}

function validateStep(step: WorkflowStep, path: string): WorkflowValidationError[] {
  switch (step.type) {
    case "session":
      return validateSessionStep(step, path);
    case "if":
      return validateConditionalStep(step, path);
    case "parallel":
      return validateParallelStep(step, path);
    case "foreach":
      return validateLoopStep(step, path);
    case "log":
      return validateLogStep(step, path);
    default: {
      // Compile-time exhaustiveness guard for WorkflowStep unions.
      const unknownStep = step as { type?: unknown };
      const _exhaustive: never = step;
      void _exhaustive;
      return [{ message: `Unknown step type: ${String(unknownStep.type)}`, path }];
    }
  }
}

function validateSessionStep(step: SessionStep, path: string): WorkflowValidationError[] {
  const { errors, add } = issues(step.name);
  const providerCapabilities =
    step.provider && isProviderId(step.provider)
      ? getProviderDefinition(step.provider).capabilities
      : undefined;

  if (!step.provider) {
    add("Session step requires 'provider' field", `${path}.provider`);
  } else if (!providerCapabilities) {
    add(
      `Invalid provider: ${step.provider}. Must be one of: ${VALID_PROVIDERS.join(", ")}`,
      `${path}.provider`
    );
  } else if (providerCapabilities.interactiveOnly) {
    add(`Provider ${step.provider} only supports interactive terminals.`, `${path}.provider`);
  }

  if (
    step.args !== undefined &&
    (!Array.isArray(step.args) || step.args.some((arg) => typeof arg !== "string"))
  ) {
    add("Use an array of strings for session arguments.", `${path}.args`);
  } else if (providerCapabilities && !providerCapabilities.interactiveOnly) {
    const problem = launchModelError(step.provider, step, step.args);
    if (problem) add(problem, path);
  }
  if (step.prompt !== undefined && typeof step.prompt !== "string") {
    add("Use text for the session prompt.", `${path}.prompt`);
  }

  if (typeof step.cwd !== "string" || !step.cwd.trim()) {
    add("Session step requires 'cwd' field", `${path}.cwd`);
  }

  if (step.wait !== undefined && !(Array.isArray(step.wait) && step.wait.every(isRecord))) {
    add("Use a list of wait conditions.", `${path}.wait`);
  } else if (step.wait) {
    for (const [i, waitCondition] of step.wait.entries()) {
      errors.push(...validateWaitCondition(waitCondition, `${path}.wait[${i}]`, step.name));
      if (
        providerCapabilities &&
        !providerCapabilities.nativeHooks &&
        WAIT_TYPES_REQUIRING_HOOKS.has(waitCondition.type)
      ) {
        add(
          `Provider ${step.provider} does not support wait condition type '${waitCondition.type}' (requires native hooks)`,
          `${path}.wait[${i}].type`
        );
      }
    }
  }

  if (step.extract) {
    for (const [key, config] of Object.entries(step.extract)) {
      errors.push(...validateExtractConfig(config, `${path}.extract.${key}`, step.name));
      if (providerCapabilities && !providerCapabilities.supportsTranscriptTailing) {
        add(
          `Provider ${step.provider} does not support extract config '${key}' (requires transcript tailing)`,
          `${path}.extract.${key}`
        );
      }
    }
  }

  if (step.onError && !VALID_ERROR_STRATEGIES.includes(step.onError)) {
    add(
      `Invalid error strategy: ${step.onError}. Must be one of: ${VALID_ERROR_STRATEGIES.join(", ")}`,
      `${path}.onError`
    );
  }

  if (step.onError === "retry" && !step.retry) {
    add("Retry configuration required when onError is 'retry'", `${path}.retry`);
  }

  if (step.retry) {
    if (!Number.isSafeInteger(step.retry.maxAttempts) || step.retry.maxAttempts < 1) {
      add("Retry maxAttempts must be at least 1", `${path}.retry.maxAttempts`);
    }

    if (
      !Number.isSafeInteger(step.retry.delay) ||
      step.retry.delay < 0 ||
      step.retry.delay > 2147483647
    ) {
      add("Retry delay must be >= 0 and at most 2147483647 milliseconds", `${path}.retry.delay`);
    }
  }

  return errors;
}

function validateWaitCondition(
  condition: WaitCondition,
  path: string,
  stepName: string
): WorkflowValidationError[] {
  const { errors, add } = issues(stepName);

  if (!VALID_WAIT_TYPES.includes(condition.type)) {
    add(
      `Invalid wait condition type: ${condition.type}. Must be one of: ${VALID_WAIT_TYPES.join(", ")}`,
      `${path}.type`
    );
  }

  if (condition.type === "event" && !condition.eventType) {
    add("Wait condition type 'event' requires 'eventType' field", `${path}.eventType`);
  }

  if (condition.type === "timeout" && condition.timeout === undefined) {
    add("Set a duration in milliseconds for a timeout.", `${path}.timeout`);
  }
  if (
    condition.timeout !== undefined &&
    (!Number.isSafeInteger(condition.timeout) || condition.timeout < 0)
  ) {
    add("Wait condition timeout must be >= 0", `${path}.timeout`);
  }

  return errors;
}

function validateExtractConfig(
  config: ExtractConfig,
  path: string,
  stepName: string
): WorkflowValidationError[] {
  const { errors, add } = issues(stepName);

  if (!config || typeof config !== "object")
    return [{ message: "Expected an extraction rule.", path, stepName }];
  if (config.required !== undefined && typeof config.required !== "boolean") {
    add("Choose true or false for required.", `${path}.required`);
  }
  if (!VALID_EXTRACT_TYPES.includes(config.type)) {
    add(
      `Invalid extract type: ${config.type}. Must be one of: ${VALID_EXTRACT_TYPES.join(", ")}`,
      `${path}.type`
    );
  }

  if (config.type === "regex" && (typeof config.pattern !== "string" || !config.pattern)) {
    add("Extract type 'regex' requires 'pattern' field", `${path}.pattern`);
  } else if (config.type === "regex" && config.pattern) {
    try {
      new RegExp(config.pattern);
    } catch {
      add("Invalid regular expression.", `${path}.pattern`);
    }
  }
  if (config.type === "jsonpath" && (typeof config.path !== "string" || !config.path.trim())) {
    add(`Extract type '${config.type}' requires 'path' field`, `${path}.path`);
  }

  return errors;
}

function validateConditionalStep(step: ConditionalStep, path: string): WorkflowValidationError[] {
  const { errors, add } = issues(step.name);

  if (typeof step.condition !== "string" || !step.condition.trim()) {
    add("Conditional step requires non-empty 'condition' field", `${path}.condition`);
  }

  if (!step.then || step.then.length === 0) {
    add("Conditional step requires at least one step in 'then' branch", `${path}.then`);
  }

  return [...errors, ...validateChildren(step, path)];
}

function validateParallelStep(step: ParallelStep, path: string): WorkflowValidationError[] {
  const { errors, add } = issues(step.name);

  if (!step.steps || step.steps.length === 0) {
    add("Parallel step requires at least one step", `${path}.steps`);
  }

  errors.push(...validateChildren(step, path));

  if (step.waitFor && !["all", "any", "none"].includes(step.waitFor)) {
    add("Parallel step waitFor must be 'all', 'any', or 'none'", `${path}.waitFor`);
  }

  return errors;
}

function validateLoopStep(step: LoopStep, path: string): WorkflowValidationError[] {
  const { errors, add } = issues(step.name);

  if (typeof step.items !== "string" || !step.items.trim()) {
    add("Foreach step requires non-empty 'items' field", `${path}.items`);
  }

  if (!step.step) {
    add("Foreach step requires 'step' field", `${path}.step`);
  }

  return [...errors, ...validateChildren(step, path)];
}

function validateLogStep(step: LogStep, path: string): WorkflowValidationError[] {
  const { errors, add } = issues(step.name);

  if (typeof step.message !== "string" || !step.message.trim()) {
    add("Log step requires non-empty 'message' field", `${path}.message`);
  }

  return errors;
}

/** Names in ${steps.name.field}. A loop adds [index] to the name of the step it repeats. */
function referencedSteps(step: WorkflowStep): string[] {
  const text = Object.values(step).filter((value) => typeof value === "string");
  return new ContextManager()
    .missing(text.join("\n"))
    .flatMap((path) => path.match(/^steps\.([^.]+?)(?:\[\d+\])?(?:\.|$)/)?.[1] ?? []);
}

interface PlacedStep {
  step: WorkflowStep;
  path: string;
}

function childBranches(step: WorkflowStep, path: string): PlacedStep[][] {
  const list = (key: string, steps: WorkflowStep[] = []) =>
    steps.map((step, i) => ({ step, path: `${path}.${key}[${i}]` }));
  if (step.type === "if") return [list("then", step.then), list("else", step.else)];
  if (step.type === "parallel") return list("steps", step.steps).map((child) => [child]);
  return step.type === "foreach" && step.step ? [[{ step: step.step, path: `${path}.step` }]] : [];
}

function validateChildren(step: WorkflowStep, path: string) {
  return childBranches(step, path)
    .flat()
    .flatMap((child) => validateStep(child.step, child.path));
}

/** Steps run in order, so a step can only read the results of steps before it. */
function findEarlyReferences(steps: WorkflowStep[]): WorkflowValidationError[] {
  const errors: WorkflowValidationError[] = [];
  const names = new Set<string>();
  const collect = ({ step, path }: PlacedStep) => {
    names.add(step.name);
    childBranches(step, path).flat().forEach(collect);
  };
  const placed = steps.map((step) => ({ step, path: `steps.${step.name}` }));
  placed.forEach(collect);

  const visit = ({ step, path }: PlacedStep, done: Set<string>) => {
    for (const name of referencedSteps(step)) {
      if (!names.has(name) || done.has(name)) continue;
      errors.push({
        message: `Step ${step.name} uses the result of ${name}, which has not run yet.`,
        path,
        stepName: step.name,
      });
    }
    if (step.type === "foreach" && step.step) done.add(step.step.name);
    // Branches cannot see each other's results, but later steps can see all of them.
    const finished = childBranches(step, path).flatMap((branch) => {
      const own = new Set(done);
      for (const child of branch) visit(child, own);
      return [...own];
    });
    for (const name of [...finished, step.name]) done.add(name);
  };

  const done = new Set<string>();
  for (const step of placed) visit(step, done);
  return errors;
}
