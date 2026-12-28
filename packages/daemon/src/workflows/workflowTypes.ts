import type { ProviderId } from "../../../core";
import type { LaunchModel } from "../../../core/src/launchModel";

export type WaitConditionType = "idle_prompt" | "permission_prompt" | "stop" | "event" | "timeout";

export interface WaitCondition {
  type: WaitConditionType;
  eventType?: string; // For type=event
  timeout?: number; // Max wait time in ms
}

export type ExtractType = "regex" | "jsonpath";

export interface ExtractConfig {
  type: ExtractType;
  required?: boolean;
  pattern?: string; // For regex
  path?: string; // For jsonpath
}

export type StepType = "session" | "if" | "parallel" | "foreach" | "log";

export type ErrorStrategy = "continue" | "fail" | "retry";

export interface RetryConfig {
  maxAttempts: number;
  delay: number; // ms
}

export interface BaseStep {
  name: string;
  type: StepType;
}

export interface SessionStep extends BaseStep, LaunchModel {
  type: "session";
  provider: ProviderId;
  cwd: string;
  args?: string[];
  env?: Record<string, string>;
  prompt?: string;
  wait?: WaitCondition[];
  extract?: Record<string, ExtractConfig>;
  onError?: ErrorStrategy;
  retry?: RetryConfig;
}

export interface ConditionalStep extends BaseStep {
  type: "if";
  condition: string;
  then: WorkflowStep[];
  else?: WorkflowStep[];
}

export interface ParallelStep extends BaseStep {
  type: "parallel";
  steps: WorkflowStep[];
  waitFor: "all" | "any" | "none";
}

export interface LoopStep extends BaseStep {
  type: "foreach";
  items: string; // Variable reference like "${files}"
  step: WorkflowStep;
}

/**
 * Log step - outputs a message
 */
export interface LogStep extends BaseStep {
  type: "log";
  message: string;
}

export type WorkflowStep = SessionStep | ConditionalStep | ParallelStep | LoopStep | LogStep;

export interface WorkflowDefinition {
  name: string;
  description?: string;
  steps: WorkflowStep[];
  env?: Record<string, string>;
  cwd?: string;
}

export type StepStatus = "pending" | "running" | "completed" | "failed" | "skipped";

export interface StepResult {
  status: StepStatus;
  sessionId?: string;
  extractedData?: Record<string, any>;
  error?: string;
  startedAt?: Date;
  completedAt?: Date;
}

export type WorkflowStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

export interface WorkflowExecution {
  id: string;
  workflowId: string;
  status: WorkflowStatus;
  startedAt: Date;
  completedAt?: Date;
  error?: string;
  context: Record<string, any>;
  stepResults: Map<string, StepResult>;
}

/**
 * Workflow context - variables passed between steps
 */
export interface WorkflowContext {
  /** Step results indexed by step name */
  steps: Record<string, StepResult>;

  /** Global variables */
  variables: Record<string, unknown>;
}

export interface WorkflowValidationError {
  /** Error message */
  message: string;

  /** Path to the error in the workflow definition */
  path?: string;

  /** Step name where error occurred */
  stepName?: string;
}
