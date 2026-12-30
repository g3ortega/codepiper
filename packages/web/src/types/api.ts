/**
 * API types matching the daemon's API responses
 */

import type { LaunchModel } from "@codepiper/core/src/launchModel";
import type * as core from "@codepiper/core/src/records";
import type { ProviderId, SessionHandle } from "@codepiper/core/src/types";

export type {
  DaemonSettingsUpdate,
  DaemonTerminalFeatureSettings as DaemonTerminalFeaturesSettings,
  GitLogEntry,
  GitStatusEntry,
  PolicyAction,
  PolicyRule,
  PushDeliveryResult as PushTestResult,
  SessionNotificationCounts,
  TerminalInfo,
  TerminalMode,
  TerminalScreen,
  WorkflowSource,
} from "@codepiper/core/src/records";
export type {
  KnownProviderId,
  ProviderCapabilities,
  ProviderId,
  ProviderInfo,
  ProviderLaunchHints,
  ProviderResumeCommandHints,
} from "@codepiper/core/src/types";

export type Session = core.Json<SessionHandle>;
export type SessionNotificationRecord = core.Json<core.SessionNotificationRecord>;
export type SessionNotificationPrefsRecord = core.Json<core.SessionNotificationPrefsRecord>;
export type Policy = core.Json<core.PolicyRecord>;
export type PolicySetSummary = core.Json<core.PolicySetSummary>;
export type PolicySet = PolicySetSummary & { policies: Policy[] };
export type PolicyDecision = core.Json<core.PolicyDecisionRecord>;
export type Workspace = core.Json<core.WorkspaceRecord>;
export type EnvSet = core.Json<core.EnvSetRecord>;
export type DaemonSettings = core.Json<core.DaemonSettingsRecord>;

export interface Event {
  id: number;
  sessionId: string;
  timestamp: string;
  source: "pty" | "hook" | "transcript";
  type: string;
  payload: Record<string, unknown>;
}

export interface NotificationListQuery {
  sessionId?: string;
  eventType?: string;
  unreadOnly?: boolean;
  before?: number;
  limit?: number;
}

export interface PushSubscriptionPayload {
  endpoint: string;
  expirationTime: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export interface PushSubscriptionRecord {
  endpoint: string;
  expirationTime: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface PushDeliveryStatus {
  enabled: boolean;
  configured: boolean;
  reasons: string[];
  publicKey?: string | null;
}

export interface CreateSessionRequest extends LaunchModel {
  provider: ProviderId;
  cwd: string;
  env?: Record<string, string>;
  args?: string[];
  billingMode?: "subscription" | "api";
  dangerousMode?: boolean;
  envSetIds?: string[];
  providerResume?: {
    providerSessionId: string;
    mode?: "resume" | "fork";
  };
  worktree?: {
    branch: string;
    createBranch: boolean;
    startPoint?: string;
    keep?: boolean;
  };
}

export interface UpdateSessionNameRequest {
  name: string | null;
}

export interface SendTextRequest {
  text: string;
  newline?: boolean;
  /** Typed characters for the live terminal. They may answer an open question. */
  raw?: boolean;
}

export interface SendKeysRequest {
  keys: string[];
}

export interface EventsQuery {
  since?: number;
  before?: number;
  limit?: number;
  source?: string;
  type?: string;
  order?: "asc" | "desc";
}

export interface Workflow {
  id: string;
  name: string;
  description?: string;
  definition: Record<string, unknown>;
  /** The saved text with its comments. Workflows from older versions have none. */
  source?: core.WorkflowSource;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowExecution {
  id: string;
  workflowId: string;
  status: "pending" | "running" | "completed" | "failed" | "cancelled";
  startedAt: string;
  completedAt?: string;
  errorMessage?: string;
  context?: Record<string, unknown>;
  /** What this run executes. Lists of runs and runs from older versions have none. */
  definition?: Record<string, unknown>;
}

export interface WorkflowValidationError {
  message: string;
  path?: string;
  line?: number;
}

export interface WorkflowExecutionStep {
  id: number;
  executionId: string;
  stepName: string;
  sessionId?: string;
  status: "pending" | "running" | "completed" | "failed" | "skipped";
  startedAt?: string;
  completedAt?: string;
  result?: unknown;
  errorMessage?: string;
}

export interface ValidateSessionRequest {
  cwd: string;
}

export interface ValidateSessionResult {
  valid: boolean;
  directoryExists: boolean;
  isGitRepo: boolean;
  errors: string[];
  warnings: string[];
  gitInfo?: {
    repoRoot: string;
    currentBranch: string;
    hasUncommittedChanges: boolean;
    branches: string[];
  };
}

export interface ValidateGitRequest {
  cwd: string;
  branch: string;
  createBranch: boolean;
}

export interface ValidateGitResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  branchExists: boolean;
  branchCheckedOut: boolean;
  checkedOutIn?: string;
  uncommittedChanges: boolean;
}

export interface GitDiffStatEntry {
  status?: string;
  origPath?: string;
  binary?: boolean;
  path: string;
  additions: number;
  deletions: number;
}
