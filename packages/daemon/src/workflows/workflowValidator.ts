/**
 * Workflow Validator
 *
 * Validates workflow structure, dependencies, and configurations
 */

import { launchModelError } from "../../../core/src/launchModel";
import {
  getProviderDefinition,
  isProviderId,
  listProviderDefinitions,
} from "../providers/registry";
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
 * - Variable references
 * - Circular dependencies
 * - Required fields
 *
 * @param workflow - Workflow to validate
 * @returns Array of validation errors (empty if valid)
 */
export function validateWorkflow(workflow: WorkflowDefinition): WorkflowValidationError[] {
  const errors: WorkflowValidationError[] = [];

  // Validate top-level structure
  if (!workflow.steps || workflow.steps.length === 0) {
    errors.push({
      message: "Workflow must have at least one step",
      path: "steps",
    });
    return errors;
  }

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

  // Validate each step
  for (const step of workflow.steps) {
    errors.push(...validateStep(step, `steps.${step.name}`));
  }

  // Check for circular dependencies
  const circularErrors = detectCircularDependencies(workflow.steps);
  errors.push(...circularErrors);

  return errors;
}

function validateStep(step: WorkflowStep, path: string): WorkflowValidationError[] {
  const errors: WorkflowValidationError[] = [];

  // Validate based on step type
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

  // Validate wait conditions
  if (step.wait) {
    for (let i = 0; i < step.wait.length; i++) {
      const waitCondition = step.wait[i];
      if (!waitCondition) {
        continue;
      }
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

  // Validate extract config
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

  // Validate error handling
  if (step.onError && !VALID_ERROR_STRATEGIES.includes(step.onError)) {
    errors.push({
      message: `Invalid error strategy: ${step.onError}. Must be one of: ${VALID_ERROR_STRATEGIES.join(", ")}`,
      path: `${path}.onError`,
      stepName: step.name,
    });
  }

  // Validate retry config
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

  // Event type requires eventType field
  if (condition.type === "event" && !condition.eventType) {
    errors.push({
      message: "Wait condition type 'event' requires 'eventType' field",
      path: `${path}.eventType`,
      stepName,
    });
  }

  // Validate timeout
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

  // Regex requires pattern
  if (config.type === "regex" && (typeof config.pattern !== "string" || !config.pattern)) {
    errors.push({
      message: "Extract type 'regex' requires 'pattern' field",
      path: `${path}.pattern`,
      stepName,
    });
  }

  // JSONPath and XPath require path
  else if (config.type === "regex" && config.pattern) {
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

  // Require condition
  if (!step.condition || step.condition.trim() === "") {
    errors.push({
      message: "Conditional step requires non-empty 'condition' field",
      path: `${path}.condition`,
      stepName: step.name,
    });
  }

  // Require then steps
  if (!step.then || step.then.length === 0) {
    errors.push({
      message: "Conditional step requires at least one step in 'then' branch",
      path: `${path}.then`,
      stepName: step.name,
    });
  }

  // Validate then steps
  if (step.then) {
    for (let i = 0; i < step.then.length; i++) {
      const thenStep = step.then[i];
      if (!thenStep) {
        continue;
      }
      errors.push(...validateStep(thenStep, `${path}.then[${i}]`));
    }
  }

  // Validate else steps
  if (step.else) {
    for (let i = 0; i < step.else.length; i++) {
      const elseStep = step.else[i];
      if (!elseStep) {
        continue;
      }
      errors.push(...validateStep(elseStep, `${path}.else[${i}]`));
    }
  }

  return errors;
}

function validateParallelStep(step: ParallelStep, path: string): WorkflowValidationError[] {
  const errors: WorkflowValidationError[] = [];

  // Require steps
  if (!step.steps || step.steps.length === 0) {
    errors.push({
      message: "Parallel step requires at least one step",
      path: `${path}.steps`,
      stepName: step.name,
    });
  }

  // Validate each parallel step
  if (step.steps) {
    for (let i = 0; i < step.steps.length; i++) {
      const parallelStep = step.steps[i];
      if (!parallelStep) {
        continue;
      }
      errors.push(...validateStep(parallelStep, `${path}.steps[${i}]`));
    }
  }

  // Validate waitFor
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

  // Require items
  if (!step.items || step.items.trim() === "") {
    errors.push({
      message: "Foreach step requires non-empty 'items' field",
      path: `${path}.items`,
      stepName: step.name,
    });
  }

  // Validate step template
  if (!step.step) {
    errors.push({
      message: "Foreach step requires 'step' field",
      path: `${path}.step`,
      stepName: step.name,
    });
  } else {
    errors.push(...validateStep(step.step, `${path}.step`));
  }

  return errors;
}

function validateLogStep(
  step: { name: string; type: "log"; message: string },
  path: string
): WorkflowValidationError[] {
  const errors: WorkflowValidationError[] = [];

  if (!step.message || step.message.trim() === "") {
    errors.push({
      message: "Log step requires non-empty 'message' field",
      path: `${path}.message`,
      stepName: step.name,
    });
  }

  return errors;
}

/**
 * Detect circular dependencies in variable references
 *
 * Checks if step A references step B and step B references step A
 */
function detectCircularDependencies(steps: WorkflowStep[]): WorkflowValidationError[] {
  const errors: WorkflowValidationError[] = [];

  // Build dependency graph
  const dependencies = new Map<string, Set<string>>();

  for (const step of steps) {
    const deps = extractStepDependencies(step);
    dependencies.set(step.name, deps);
  }

  // Check for cycles using DFS
  const visited = new Set<string>();
  const recursionStack = new Set<string>();

  function hasCycle(stepName: string): boolean {
    if (recursionStack.has(stepName)) {
      return true; // Found cycle
    }

    if (visited.has(stepName)) {
      return false; // Already checked
    }

    visited.add(stepName);
    recursionStack.add(stepName);

    const deps = dependencies.get(stepName) || new Set();
    for (const dep of deps) {
      if (hasCycle(dep)) {
        return true;
      }
    }

    recursionStack.delete(stepName);
    return false;
  }

  for (const step of steps) {
    visited.clear();
    recursionStack.clear();

    if (hasCycle(step.name)) {
      errors.push({
        message: `Circular dependency detected involving step: ${step.name}`,
        stepName: step.name,
      });
    }
  }

  return errors;
}

/**
 * Extract step dependencies from variable references
 *
 * Looks for ${steps.stepName.*} patterns
 */
function extractStepDependencies(step: WorkflowStep): Set<string> {
  const dependencies = new Set<string>();
  const variablePattern = /\$\{steps\.([^.}]+)/g;

  // Convert step to JSON to search all string fields
  const stepJson = JSON.stringify(step);
  let match: RegExpExecArray | null;

  // biome-ignore lint/suspicious/noAssignInExpressions: Standard regex pattern matching
  while ((match = variablePattern.exec(stepJson)) !== null) {
    const dependency = match[1];
    if (dependency) {
      dependencies.add(dependency);
    }
  }

  return dependencies;
}
