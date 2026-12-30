/**
 * Records that the daemon sends and the dashboard or the CLI reads
 */

type JsonValue<V> = V extends Date ? string : V;

/** A record as JSON carries it, with its dates as text. */
export type Json<T> = { [K in keyof T]: JsonValue<T[K]> };

export interface SessionNotificationRecord {
  id: number;
  sessionId: string;
  provider: string;
  eventType: string;
  sourceEventId: number | null;
  title: string;
  body: string | null;
  payload: Record<string, unknown>;
  createdAt: Date;
  readAt: Date | null;
  readSource: string | null;
}

export interface SessionNotificationCounts {
  totalUnread: number;
  bySession: Record<string, number>;
}

export interface SessionNotificationPrefsRecord {
  sessionId: string;
  enabled: boolean | null;
  updatedAt: Date;
}

export interface PushDeliveryResult {
  attempted: number;
  delivered: number;
  expired: number;
  failed: number;
  skipped: boolean;
  reason?: "not_available" | "no_subscriptions";
}

export type PolicyAction = "allow" | "deny" | "ask";

/**
 * A single policy rule that matches against PermissionRequest criteria
 */
export interface PolicyRule {
  /** Unique identifier for this rule */
  id: string;

  /** Action to take if this rule matches */
  action: PolicyAction;

  /** Tool name pattern(s) to match against (glob supported) */
  tool?: string | string[];

  /** Argument patterns to match (key -> pattern) */
  args?: Record<string, string | string[]>;

  /** CWD pattern(s) to match against */
  cwd?: string | string[];

  /** Session ID pattern(s) to match against */
  session?: string | string[];

  /** Human-readable explanation for the decision */
  reason?: string;
}

export interface PolicyRecord {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  priority: number;
  sessionId?: string;
  rules: PolicyRule[];
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Policy set summary (with counts from joins)
 */
export interface PolicySetSummary {
  id: string;
  name: string;
  description?: string;
  isDefault: boolean;
  policyCount: number;
  sessionCount: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Policy decision record (audit log)
 */
export interface PolicyDecisionRecord {
  id: number;
  sessionId: string;
  eventId?: number;
  policyId?: string;
  toolName: string;
  args?: Record<string, unknown>;
  decision: PolicyAction;
  reason?: string;
  timestamp: Date;
}

/** The text that a person wrote, with its comments and layout. */
export interface WorkflowSource {
  text: string;
  format: "yaml" | "json";
}

export interface WorkspaceRecord {
  id: string;
  name: string;
  path: string;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Env set record (with masked values)
 */
export interface EnvSetRecord {
  id: string;
  name: string;
  description?: string;
  maskedVars: Record<string, string>;
  varCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface DaemonTerminalFeatureSettings {
  wsPtyPasteEnabled: boolean;
  latencyProbesEnabled: boolean;
  diagnosticsPanelEnabled: boolean;
  wsPtyPasteCanaryPercent: number;
  latencyProbesCanaryPercent: number;
  diagnosticsPanelCanaryPercent: number;
}

/** What happens when no rule matches. */
export type DefaultPolicyAction = Exclude<PolicyAction, "allow">;

export interface DaemonSettingsRecord {
  preserveSessions: boolean;
  defaultPolicyAction: DefaultPolicyAction;
  forwardSshAuthSock: boolean;
  codexHostAccessProfileEnabled: boolean;
  terminalFeatures: DaemonTerminalFeatureSettings;
  notificationsEnabled: boolean;
  systemNotificationsEnabled: boolean;
  notificationSoundsEnabled: boolean;
  notificationEventDefaults: Record<string, boolean>;
  notificationSoundMap: Record<string, string>;
  updatedAt: Date;
}

export type DaemonSettingsUpdate = Partial<
  Omit<DaemonSettingsRecord, "updatedAt" | "terminalFeatures">
> & { terminalFeatures?: Partial<DaemonTerminalFeatureSettings> };

export interface GitStatusEntry {
  path: string;
  indexStatus: string;
  workTreeStatus: string;
  isUntracked: boolean;
  isRenamed: boolean;
  origPath?: string;
  /** Blob IDs in the last commit and in the index, with "+x" for an executable file. */
  headHash?: string;
  indexHash?: string;
  /** Moves when the file on disk is written, or the submodule is on another commit. */
  stamp?: string;
  /** Null when nothing is on disk. Only for the paths that the caller asked for. */
  workTreeHash?: string | null;
}

export interface GitLogEntry {
  hash: string;
  shortHash: string;
  author: string;
  email: string;
  date: string;
  message: string;
}

export type TerminalMode = "interactive" | "scroll" | "search";

export interface TerminalInfo {
  mode: TerminalMode;
  cols: number;
  rows: number;
  scrollPosition?: number;
  historySize?: number;
}

export interface TerminalCursor {
  x: number;
  y: number;
  visible: boolean;
}

/** What a scroll, search or mode request leads to. */
export interface TerminalScreen {
  info: TerminalInfo;
  output: string;
  cursor?: TerminalCursor;
}
