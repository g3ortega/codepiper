import { setTimeout as delay } from "node:timers/promises";
import { launchModelFields } from "../../../core/src/launchModel";
import type { Database } from "../db/db";
import { createWorkflowDb } from "../db/workflowDb";
import { bundledEffortError } from "../providers/codexCatalog";
import { getProviderDefinition } from "../providers/registry";
import type { SessionManager } from "../sessions/sessionManager";
import { ContextManager } from "./contextManager";
import { ResultExtractor } from "./resultExtractor";
import { WaitConditionPoller } from "./waitConditionPoller";
import type {
  ConditionalStep,
  LoopStep,
  ParallelStep,
  SessionStep,
  StepResult,
  WorkflowDefinition,
  WorkflowExecution,
  WorkflowStep,
} from "./workflowTypes";

export interface WorkflowRunnerOptions {
  sessionManager: SessionManager;
  database: Database;
  checkInput?: (sessionId: string, text: string) => Promise<void>;
}

interface WorkflowRun {
  execution: WorkflowExecution;
  controller: AbortController;
  // Detached loop iterations can have the same step name but distinct database IDs.
  activeSteps: Map<number, StepResult>;
  // A failed attempt can leave a live session behind during a retry delay.
  unfinishedSessions: Set<string>;
}

const STOP_GRACE_MS = 1000;

export class WorkflowRunner {
  private sessionManager: SessionManager;
  private database: Database;
  private readonly checkInput: WorkflowRunnerOptions["checkInput"];
  readonly executions = new Map<string, WorkflowRun>();
  private poller: WaitConditionPoller;
  private extractor: ResultExtractor;

  constructor(options: WorkflowRunnerOptions) {
    this.sessionManager = options.sessionManager;
    this.database = options.database;
    this.checkInput = options.checkInput;
    this.poller = new WaitConditionPoller(this.database);
    this.extractor = new ResultExtractor(this.database);
  }

  /**
   * Start workflow execution
   * @param workflow - Workflow definition
   * @param executionId - Optional execution ID (if not provided, generates new one)
   * @param variables - Initial variables for context
   * @returns Execution ID
   */
  async start(
    workflow: WorkflowDefinition,
    executionId?: string,
    variables: Record<string, any> = {}
  ): Promise<string> {
    const execId = executionId || crypto.randomUUID();
    const isNewExecution = !executionId;

    const execution: WorkflowExecution = {
      id: execId,
      workflowId: workflow.name,
      status: "running",
      startedAt: new Date(),
      context: { ...variables },
      stepResults: new Map(),
    };

    // Create execution in database if this is a new execution (not passed from API)
    if (isNewExecution) {
      const workflowDb = createWorkflowDb(this.database);
      workflowDb.createExecution({
        id: execId,
        workflowId: workflow.name,
        status: "running",
        context: variables,
      });
    }

    const run: WorkflowRun = {
      execution,
      controller: new AbortController(),
      activeSteps: new Map(),
      unfinishedSessions: new Set(),
    };
    this.executions.set(execId, run);
    this.executeWorkflow(run, workflow).catch((error) => {
      if (execution.status !== "running") return;
      run.unfinishedSessions.clear();
      execution.status = "failed";
      execution.error = error instanceof Error ? error.message : String(error);
      execution.completedAt = new Date();
      createWorkflowDb(this.database).updateExecution(execId, {
        status: "failed",
        errorMessage: execution.error,
        completedAt: execution.completedAt,
      });
    });

    return execId;
  }

  getExecution(executionId: string): WorkflowExecution | undefined {
    return this.executions.get(executionId)?.execution;
  }

  /**
   * Cancel running execution
   */
  async cancel(executionId: string): Promise<void> {
    const run = this.executions.get(executionId);
    if (!run) {
      throw new Error(`Execution ${executionId} not found`);
    }

    const { execution, controller, activeSteps, unfinishedSessions } = run;
    if (execution.status !== "running") {
      throw new Error(`Execution ${executionId} is not running`);
    }

    const completedAt = new Date();
    const workflowDb = createWorkflowDb(this.database);
    this.database.db.transaction(() => {
      workflowDb.updateExecution(executionId, { status: "cancelled", completedAt });
      for (const [stepId, step] of activeSteps) {
        workflowDb.updateStep(stepId, {
          status: "skipped",
          startedAt: step.startedAt,
          completedAt,
        });
      }
    })();

    execution.status = "cancelled";
    execution.completedAt = completedAt;
    for (const result of activeSteps.values()) {
      result.status = "skipped";
      result.completedAt = completedAt;
    }
    activeSteps.clear();
    controller.abort();

    // A stuck provider must not delay sibling stops or hold the API request open.
    if (!unfinishedSessions.size) return;
    const stops = Array.from(unfinishedSessions, (id) => this.stopSession(id));
    unfinishedSessions.clear();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all(stops),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, STOP_GRACE_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async stopSession(id: string): Promise<void> {
    try {
      await this.sessionManager.stopSession(id);
    } catch {
      // A session may already have exited independently.
    }
  }

  /**
   * Wait for execution to complete
   * @param executionId - Execution ID
   * @param timeout - Max wait time in ms
   */
  async waitForCompletion(executionId: string, timeout: number): Promise<void> {
    const startTime = Date.now();

    while (true) {
      const execution = this.getExecution(executionId);
      if (!execution) {
        throw new Error(`Execution ${executionId} not found`);
      }

      if (execution.status !== "running") {
        return;
      }

      if (Date.now() - startTime > timeout) {
        throw new Error(`Workflow execution timeout after ${timeout}ms`);
      }

      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  private async executeWorkflow(run: WorkflowRun, workflow: WorkflowDefinition): Promise<void> {
    const { execution, controller } = run;
    const workflowDb = createWorkflowDb(this.database);
    const contextManager = new ContextManager();
    for (const [key, value] of Object.entries(execution.context)) {
      contextManager.set(key, value);
    }

    workflowDb.updateExecution(execution.id, { status: "running" });
    for (const step of workflow.steps) {
      await this.executeStepWithErrorHandling(run, step, contextManager);
    }

    controller.signal.throwIfAborted();
    run.unfinishedSessions.clear();
    execution.status = "completed";
    execution.completedAt = new Date();
    workflowDb.updateExecution(execution.id, {
      status: "completed",
      completedAt: execution.completedAt,
    });
  }

  private async executeStepWithErrorHandling(
    run: WorkflowRun,
    step: WorkflowStep,
    contextManager: ContextManager
  ): Promise<void> {
    const { signal } = run.controller;
    const strategy = step.type === "session" ? step.onError : undefined;
    const retry = step.type === "session" && strategy === "retry" ? step.retry : undefined;
    const maxAttempts = Math.max(1, retry?.maxAttempts ?? 1);

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      signal.throwIfAborted();
      const result = await this.executeStep(run, step, contextManager);
      signal.throwIfAborted();
      if (result.status !== "failed" || strategy === "continue") return;

      if (strategy !== "retry") {
        throw new Error(`Step ${step.name} failed: ${result.error}`);
      }
      if (attempt === maxAttempts) {
        throw new Error(
          `Step ${step.name} failed after ${maxAttempts} attempt(s): ${result.error}`
        );
      }
      // The next attempt opens its own terminal. Keep only the last one for inspection.
      if (result.sessionId) {
        run.unfinishedSessions.delete(result.sessionId);
        await this.stopSession(result.sessionId);
        signal.throwIfAborted();
      }
      if (retry && retry.delay > 0) {
        await delay(retry.delay, undefined, { signal });
      }
    }

    throw new Error(`Step ${step.name} failed unexpectedly`);
  }

  /**
   * All step types share the same terminal transitions. Cancellation already
   * finalized active records, so a late result must never write them again.
   */
  private async executeStep(
    run: WorkflowRun,
    step: WorkflowStep,
    contextManager: ContextManager
  ): Promise<StepResult> {
    const { execution, controller, activeSteps } = run;
    const workflowDb = createWorkflowDb(this.database);
    const stepResult: StepResult = { status: "running", startedAt: new Date() };
    const stepId = workflowDb.createStep({
      executionId: execution.id,
      stepName: step.name,
      status: "running",
    });
    execution.stepResults.set(step.name, stepResult);
    activeSteps.set(stepId, stepResult);

    try {
      let data: StepResult["extractedData"];
      switch (step.type) {
        case "session":
          data = await this.executeSessionStep(run, step, contextManager, stepId, stepResult);
          break;
        case "if":
          data = await this.executeConditionalStep(run, step, contextManager);
          break;
        case "parallel":
          data = await this.executeParallelStep(run, step, contextManager);
          break;
        case "foreach":
          data = await this.executeLoopStep(run, step, contextManager);
          break;
        case "log":
          data = { message: contextManager.substitute(step.message) };
          break;
        default:
          throw new Error(`Unsupported step type: ${(step as { type: string }).type}`);
      }

      controller.signal.throwIfAborted();
      stepResult.status = "completed";
      stepResult.completedAt = new Date();
      if (data) stepResult.extractedData = data;
      workflowDb.updateStep(stepId, {
        status: "completed",
        completedAt: stepResult.completedAt,
        result: data,
      });
      if (stepResult.sessionId) run.unfinishedSessions.delete(stepResult.sessionId);
    } catch (error) {
      controller.signal.throwIfAborted();
      stepResult.status = "failed";
      stepResult.error = error instanceof Error ? error.message : String(error);
      stepResult.completedAt = new Date();
      workflowDb.updateStep(stepId, {
        status: "failed",
        errorMessage: stepResult.error,
        completedAt: stepResult.completedAt,
      });
    } finally {
      activeSteps.delete(stepId);
    }
    return stepResult;
  }

  private async executeSessionStep(
    run: WorkflowRun,
    step: SessionStep,
    contextManager: ContextManager,
    stepId: number,
    stepResult: StepResult
  ): Promise<StepResult["extractedData"]> {
    const { signal } = run.controller;
    const cwd = this.fill(step.cwd, "cwd", contextManager);
    const prompt = step.prompt ? this.fill(step.prompt, "prompt", contextManager) : undefined;

    if (getProviderDefinition(step.provider).capabilities.interactiveOnly) {
      throw new Error(`Provider ${step.provider} only supports interactive terminals.`);
    }

    if (step.provider === "codex" && step.model && step.effort) {
      const problem = await bundledEffortError(step.provider, step);
      signal.throwIfAborted();
      if (problem) throw new Error(problem);
    }
    const session = await this.sessionManager.createSession({
      provider: step.provider,
      ...launchModelFields(step),
      ...(step.provider === "claude-code"
        ? { billingMode: "api" as const, requireApiKey: true }
        : {}),
      cwd,
      env: step.env,
      args: step.args,
    });

    // Creation cannot be interrupted. A late handle was invisible to cancel().
    if (signal.aborted) {
      void this.stopSession(session.id);
      signal.throwIfAborted();
    }
    stepResult.sessionId = session.id;
    if (run.execution.status === "running") run.unfinishedSessions.add(session.id);
    createWorkflowDb(this.database).updateStep(stepId, {
      sessionId: session.id,
      startedAt: stepResult.startedAt,
    });

    if (prompt) {
      const check = this.checkInput;
      await this.sessionManager.sendText(session.id, prompt, {
        submit: true,
        signal,
        initial: true,
        beforeWrite: check ? () => check(session.id, prompt) : undefined,
      });
      signal.throwIfAborted();
    }

    if (step.wait?.length) {
      await this.poller.wait(session.id, step.wait, signal);
      signal.throwIfAborted();
    }

    if (!step.extract) return;
    this.sessionManager.drainTranscript?.(session.id);
    const extractedData = this.extractor.extractAll(session.id, step.extract);
    signal.throwIfAborted();
    for (const [key, value] of Object.entries(extractedData)) {
      this.setStepContextValue(contextManager, run.execution, step.name, key, value);
    }
    return extractedData;
  }

  private async executeConditionalStep(
    run: WorkflowRun,
    step: ConditionalStep,
    contextManager: ContextManager
  ) {
    const matched = this.evaluateCondition(step.condition, contextManager);
    const selectedBranch = matched ? step.then : (step.else ?? []);
    for (const childStep of selectedBranch) {
      await this.executeStepWithErrorHandling(run, childStep, contextManager);
    }
    return { branch: matched ? "then" : "else", matched };
  }

  private async executeParallelStep(
    run: WorkflowRun,
    step: ParallelStep,
    contextManager: ContextManager
  ) {
    const waitFor = step.waitFor ?? "all";
    const branches = step.steps.map((childStep) =>
      this.executeParallelBranch(run, childStep, contextManager)
    );

    // Branches report errors as values and remain cancellable while the workflow runs.
    if (waitFor === "none") {
      return { waitFor, launched: branches.length };
    }

    if (waitFor === "any") {
      try {
        const winner = await Promise.any(
          branches.map(async (promise) => {
            const result = await promise;
            if (result.status === "completed") return result;
            throw new Error(result.error ?? `${result.stepName} failed`);
          })
        );
        return { waitFor, winner: winner.stepName, launched: branches.length };
      } catch {
        run.controller.signal.throwIfAborted();
        const settled = await Promise.all(branches);
        throw new Error(
          `Parallel step ${step.name} failed: no branch completed successfully (${settled
            .map((branch) => branch.stepName)
            .join(", ")})`
        );
      }
    }

    const results = await Promise.all(branches);
    const failed = results.filter((result) => result.status === "failed");
    if (failed.length > 0) {
      throw new Error(
        `Parallel branches failed: ${failed
          .map((branch) => `${branch.stepName} (${branch.error ?? "unknown error"})`)
          .join(", ")}`
      );
    }
    return { waitFor, completed: results.length, failed: 0 };
  }

  private async executeParallelBranch(
    run: WorkflowRun,
    childStep: WorkflowStep,
    contextManager: ContextManager
  ): Promise<{ stepName: string; status: "completed" | "failed"; error?: string }> {
    try {
      await this.executeStepWithErrorHandling(run, childStep, contextManager);
      return { stepName: childStep.name, status: "completed" };
    } catch (error) {
      return {
        stepName: childStep.name,
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async executeLoopStep(run: WorkflowRun, step: LoopStep, contextManager: ContextManager) {
    const previousContext = contextManager.getAllContext();
    try {
      const items = this.resolveLoopItems(step.items, contextManager);
      const stepNames: string[] = [];
      for (let index = 0; index < items.length; index++) {
        run.controller.signal.throwIfAborted();
        contextManager.set("item", items[index]);
        contextManager.set("index", index);
        const iterationStep: WorkflowStep = {
          ...step.step,
          name: `${step.step.name}[${index}]`,
        };
        stepNames.push(iterationStep.name);
        await this.executeStepWithErrorHandling(run, iterationStep, contextManager);
      }

      run.controller.signal.throwIfAborted();
      this.setStepContextValue(contextManager, run.execution, step.name, "results", items);
      return { iterations: items.length, stepNames };
    } finally {
      contextManager.set("item", previousContext.item);
      contextManager.set("index", previousContext.index);
    }
  }

  /** A forgotten variable must stop the step, not reach a paid conversation as text. */
  private fill(text: string, field: string, contextManager: ContextManager): string {
    const missing = contextManager.missing(text);
    if (missing.length)
      throw new Error(
        `Unresolved variable in ${field}: ${missing.map((name) => `\${${name}}`).join(", ")}`
      );
    return contextManager.substitute(text);
  }

  private evaluateCondition(condition: string, contextManager: ContextManager): boolean {
    const substituted = this.fill(condition, "condition", contextManager).trim();
    if (!substituted) {
      return false;
    }

    const match = substituted.match(/^(.*?)(===|!==|==|!=|>=|<=|>|<)(.*)$/);
    if (!match) {
      return this.toBoolean(this.parseConditionValue(substituted));
    }

    const leftRaw = match[1];
    const operator = match[2];
    const rightRaw = match[3];
    if (leftRaw === undefined || operator === undefined || rightRaw === undefined) {
      return false;
    }
    const left = this.parseConditionValue(leftRaw);
    const right = this.parseConditionValue(rightRaw);

    switch (operator) {
      case "===":
        return left === right;
      case "!==":
        return left !== right;
      case "==":
        return this.areConditionValuesEqual(left, right);
      case "!=":
        return !this.areConditionValuesEqual(left, right);
      case ">":
        return this.compareValues(left, right) > 0;
      case "<":
        return this.compareValues(left, right) < 0;
      case ">=":
        return this.compareValues(left, right) >= 0;
      case "<=":
        return this.compareValues(left, right) <= 0;
      default:
        return false;
    }
  }

  private parseConditionValue(raw: string): unknown {
    const value = raw.trim();
    if (value === "") {
      return "";
    }

    const quotedMatch = value.match(/^(['"])(.*)\1$/);
    if (quotedMatch) {
      return quotedMatch[2];
    }

    if (value === "true") return true;
    if (value === "false") return false;
    if (value === "null") return null;
    if (value === "undefined") return undefined;

    const num = Number(value);
    if (!Number.isNaN(num)) {
      return num;
    }

    return value;
  }

  private compareValues(left: unknown, right: unknown): number {
    if (typeof left === "number" && typeof right === "number") {
      return left - right;
    }

    return String(left).localeCompare(String(right));
  }

  private areConditionValuesEqual(left: unknown, right: unknown): boolean {
    if (left === right) {
      return true;
    }

    if (typeof left === "number" && typeof right === "string") {
      const parsed = Number(right);
      return !Number.isNaN(parsed) && left === parsed;
    }

    if (typeof left === "string" && typeof right === "number") {
      const parsed = Number(left);
      return !Number.isNaN(parsed) && parsed === right;
    }

    return String(left) === String(right);
  }

  private toBoolean(value: unknown): boolean {
    if (typeof value === "boolean") return value;
    if (typeof value === "number") return value !== 0;
    if (typeof value === "string") {
      const normalized = value.trim().toLowerCase();
      return normalized !== "" && normalized !== "false" && normalized !== "0";
    }
    return Boolean(value);
  }

  private resolveLoopItems(itemsExpr: string, contextManager: ContextManager): unknown[] {
    const exactVariableMatch = itemsExpr.trim().match(/^\$\{([^}]+)\}$/);
    let resolved: unknown;

    if (exactVariableMatch) {
      const variablePath = exactVariableMatch[1];
      resolved = variablePath ? contextManager.get(variablePath.trim()) : undefined;
    } else {
      resolved = contextManager.substitute(itemsExpr);
    }

    if (Array.isArray(resolved)) {
      return resolved;
    }

    if (typeof resolved === "string") {
      const trimmed = resolved.trim();
      if (!trimmed) {
        return [];
      }

      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed;
        }
      } catch {
        // Fall through to comma-delimited values.
      }

      if (trimmed.includes(",")) {
        return trimmed
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0);
      }

      return [trimmed];
    }

    throw new Error(`Foreach step expected array-like items, got ${typeof resolved}`);
  }

  private setStepContextValue(
    contextManager: ContextManager,
    execution: WorkflowExecution,
    stepName: string,
    key: string,
    value: unknown
  ): void {
    const steps = contextManager.get("steps");
    const stepsObj: Record<string, any> =
      steps && typeof steps === "object" && !Array.isArray(steps) ? steps : {};
    const stepObj: Record<string, any> =
      stepsObj[stepName] &&
      typeof stepsObj[stepName] === "object" &&
      !Array.isArray(stepsObj[stepName])
        ? stepsObj[stepName]
        : {};

    stepObj[key] = value;
    stepsObj[stepName] = stepObj;
    contextManager.set("steps", stepsObj);

    const executionSteps: Record<string, any> =
      execution.context.steps &&
      typeof execution.context.steps === "object" &&
      !Array.isArray(execution.context.steps)
        ? execution.context.steps
        : {};
    const executionStepObj: Record<string, any> =
      executionSteps[stepName] &&
      typeof executionSteps[stepName] === "object" &&
      !Array.isArray(executionSteps[stepName])
        ? executionSteps[stepName]
        : {};

    executionStepObj[key] = value;
    executionSteps[stepName] = executionStepObj;
    execution.context.steps = executionSteps;

    // Keep dotted-path compatibility for older callers.
    execution.context[`steps.${stepName}.${key}`] = value;
  }
}
