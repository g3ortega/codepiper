/**
 * Workflow Validator
 *
 * Validates workflow structure, dependencies, and configurations
 */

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

/**
 * Validate a workflow definition
 *
 * Checks:
 * - Workflow structure
 * - Step configurations
 * - References to steps that have not run yet
 * - Required fields
 *
 * @param workflow - Workflow to validate
 * @returns Array of validation errors (empty if valid)
 */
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

function validateStep(step: WorkflowStep, path: string): WorkflowValidationError[] {
  const errors: WorkflowValidationError[] = [];

  switch (step.type) {
    case "session":
      errors.push(...validateSessionStep(step, path));
      break;
    case "if":
      errors.push(...validateConditionalStep(step, path));
      break;
    case "parallel":
      errors.push(...validateParallelStep(step, path));
      break;
    case "foreach":
      errors.push(...validateLoopStep(step, path));
      break;
    case "log":
      errors.push(...validateLogStep(step, path));
      break;
    default: {
      // Keeps runtime safety if parser types drift in the future.
      // Compile-time exhaustiveness guard for WorkflowStep unions.
      const unknownStep = step as { type?: unknown };
      const _exhaustive: never = step;
      void _exhaustive;
      errors.push({
        message: `Unknown step type: ${String(unknownStep.type)}`,
        path,
      });
    }
  }

  return errors;
}

function validateSessionStep(step: SessionStep, path: string): WorkflowValidationError[] {
  const errors: WorkflowValidationError[] = [];
  const providerCapabilities =
    step.provider && isProviderId(step.provider)
      ? getProviderDefinition(step.provider).capabilities
      : undefined;

  if (!step.provider) {
    errors.push({
      message: "Session step requires 'provider' field",
      path: `${path}.provider`,
      stepName: step.name,
    });
  } else if (!providerCapabilities) {
    errors.push({
      message: `Invalid provider: ${step.provider}. Must be one of: ${VALID_PROVIDERS.join(", ")}`,
      path: `${path}.provider`,
      stepName: step.name,
    });
  } else if (providerCapabilities.interactiveOnly) {
    errors.push({
      message: `Provider ${step.provider} only supports interactive terminals.`,
      path: `${path}.provider`,
      stepName: step.name,
    });
  }

  if (
    step.args !== undefined &&
    (!Array.isArray(step.args) || step.args.some((arg) => typeof arg !== "string"))
  ) {
    errors.push({
      message: "Use an array of strings for session arguments.",
      path: `${path}.args`,
      stepName: step.name,
    });
  } else if (providerCapabilities && !providerCapabilities.interactiveOnly) {
    const problem = launchModelError(step.provider, step, step.args);
    if (problem) errors.push({ message: problem, path, stepName: step.name });
  }
  if (step.prompt !== undefined && typeof step.prompt !== "string") {
    errors.push({
      message: "Use text for the session prompt.",
      path: `${path}.prompt`,
      stepName: step.name,
    });
  }

  if (typeof step.cwd !== "string" || !step.cwd.trim()) {
    errors.push({
      message: "Session step requires 'cwd' field",
      path: `${path}.cwd`,
      stepName: step.name,
    });
  }

  if (step.wait !== undefined && !(Array.isArray(step.wait) && step.wait.every(isRecord))) {
    errors.push({
      message: "Use a list of wait conditions.",
      path: `${path}.wait`,
      stepName: step.name,
    });
  } else if (step.wait) {
    for (const [i, waitCondition] of step.wait.entries()) {
      errors.push(...validateWaitCondition(waitCondition, `${path}.wait[${i}]`, step.name));
      if (
        providerCapabilities &&
        !providerCapabilities.nativeHooks &&
        WAIT_TYPES_REQUIRING_HOOKS.has(waitCondition.type)
      ) {
        errors.push({
          message: `Provider ${step.provider} does not support wait condition type '${waitCondition.type}' (requires native hooks)`,
          path: `${path}.wait[${i}].type`,
          stepName: step.name,
        });
      }
    }
  }

  if (step.extract) {
    for (const [key, config] of Object.entries(step.extract)) {
      errors.push(...validateExtractConfig(config, `${path}.extract.${key}`, step.name));
      if (providerCapabilities && !providerCapabilities.supportsTranscriptTailing) {
        errors.push({
          message: `Provider ${step.provider} does not support extract config '${key}' (requires transcript tailing)`,
          path: `${path}.extract.${key}`,
          stepName: step.name,
        });
      }
    }
  }

  if (step.onError && !VALID_ERROR_STRATEGIES.includes(step.onError)) {
    errors.push({
      message: `Invalid error strategy: ${step.onError}. Must be one of: ${VALID_ERROR_STRATEGIES.join(", ")}`,
      path: `${path}.onError`,
      stepName: step.name,
    });
  }

  if (step.onError === "retry" && !step.retry) {
    errors.push({
      message: "Retry configuration required when onError is 'retry'",
      path: `${path}.retry`,
      stepName: step.name,
    });
  }

  if (step.retry) {
    if (!Number.isSafeInteger(step.retry.maxAttempts) || step.retry.maxAttempts < 1) {
      errors.push({
        message: "Retry maxAttempts must be at least 1",
        path: `${path}.retry.maxAttempts`,
        stepName: step.name,
      });
    }

    if (
      !Number.isSafeInteger(step.retry.delay) ||
      step.retry.delay < 0 ||
      step.retry.delay > 2147483647
    ) {
      errors.push({
        message: "Retry delay must be >= 0 and at most 2147483647 milliseconds",
        path: `${path}.retry.delay`,
        stepName: step.name,
      });
    }
  }

  return errors;
}

function validateWaitCondition(
  condition: WaitCondition,
  path: string,
  stepName: string
): WorkflowValidationError[] {
  const errors: WorkflowValidationError[] = [];

  if (!VALID_WAIT_TYPES.includes(condition.type)) {
    errors.push({
      message: `Invalid wait condition type: ${condition.type}. Must be one of: ${VALID_WAIT_TYPES.join(", ")}`,
      path: `${path}.type`,
      stepName,
    });
  }

  if (condition.type === "event" && !condition.eventType) {
    errors.push({
      message: "Wait condition type 'event' requires 'eventType' field",
      path: `${path}.eventType`,
      stepName,
    });
  }

  if (condition.type === "timeout" && condition.timeout === undefined) {
    errors.push({
      message: "Set a duration in milliseconds for a timeout.",
      path: `${path}.timeout`,
      stepName,
    });
  }
  if (
    condition.timeout !== undefined &&
    (!Number.isSafeInteger(condition.timeout) || condition.timeout < 0)
  ) {
    errors.push({
      message: "Wait condition timeout must be >= 0",
      path: `${path}.timeout`,
      stepName,
    });
  }

  return errors;
}

function validateExtractConfig(
  config: ExtractConfig,
  path: string,
  stepName: string
): WorkflowValidationError[] {
  const errors: WorkflowValidationError[] = [];

  if (!config || typeof config !== "object")
    return [{ message: "Expected an extraction rule.", path, stepName }];
  if (config.required !== undefined && typeof config.required !== "boolean") {
    errors.push({
      message: "Choose true or false for required.",
      path: `${path}.required`,
      stepName,
    });
  }
  if (!VALID_EXTRACT_TYPES.includes(config.type)) {
    errors.push({
      message: `Invalid extract type: ${config.type}. Must be one of: ${VALID_EXTRACT_TYPES.join(", ")}`,
      path: `${path}.type`,
      stepName,
    });
  }

  if (config.type === "regex" && (typeof config.pattern !== "string" || !config.pattern)) {
    errors.push({
      message: "Extract type 'regex' requires 'pattern' field",
      path: `${path}.pattern`,
      stepName,
    });
  } else if (config.type === "regex" && config.pattern) {
    try {
      new RegExp(config.pattern);
    } catch {
      errors.push({ message: "Invalid regular expression.", path: `${path}.pattern`, stepName });
    }
  }
  if (config.type === "jsonpath" && (typeof config.path !== "string" || !config.path.trim())) {
    errors.push({
      message: `Extract type '${config.type}' requires 'path' field`,
      path: `${path}.path`,
      stepName,
    });
  }

  return errors;
}

function validateConditionalStep(step: ConditionalStep, path: string): WorkflowValidationError[] {
  const errors: WorkflowValidationError[] = [];

  if (typeof step.condition !== "string" || !step.condition.trim()) {
    errors.push({
      message: "Conditional step requires non-empty 'condition' field",
      path: `${path}.condition`,
      stepName: step.name,
    });
  }

  if (!step.then || step.then.length === 0) {
    errors.push({
      message: "Conditional step requires at least one step in 'then' branch",
      path: `${path}.then`,
      stepName: step.name,
    });
  }

  return [...errors, ...validateChildren(step, path)];
}

function validateParallelStep(step: ParallelStep, path: string): WorkflowValidationError[] {
  const errors: WorkflowValidationError[] = [];

  if (!step.steps || step.steps.length === 0) {
    errors.push({
      message: "Parallel step requires at least one step",
      path: `${path}.steps`,
      stepName: step.name,
    });
  }

  errors.push(...validateChildren(step, path));

  if (step.waitFor && !["all", "any", "none"].includes(step.waitFor)) {
    errors.push({
      message: "Parallel step waitFor must be 'all', 'any', or 'none'",
      path: `${path}.waitFor`,
      stepName: step.name,
    });
  }

  return errors;
}

function validateLoopStep(step: LoopStep, path: string): WorkflowValidationError[] {
  const errors: WorkflowValidationError[] = [];

  if (typeof step.items !== "string" || !step.items.trim()) {
    errors.push({
      message: "Foreach step requires non-empty 'items' field",
      path: `${path}.items`,
      stepName: step.name,
    });
  }

  if (!step.step) {
    errors.push({
      message: "Foreach step requires 'step' field",
      path: `${path}.step`,
      stepName: step.name,
    });
  }

  return [...errors, ...validateChildren(step, path)];
}

function validateLogStep(
  step: { name: string; type: "log"; message: string },
  path: string
): WorkflowValidationError[] {
  const errors: WorkflowValidationError[] = [];

  if (typeof step.message !== "string" || !step.message.trim()) {
    errors.push({
      message: "Log step requires non-empty 'message' field",
      path: `${path}.message`,
      stepName: step.name,
    });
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
