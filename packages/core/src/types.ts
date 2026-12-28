/**
 * Core types for the CodePiper system
 */

export const SUPPORTED_PROVIDERS = ["claude-code", "codex", "opencode"] as const;
export type KnownProviderId = (typeof SUPPORTED_PROVIDERS)[number];
export type ProviderId = KnownProviderId | (string & {});

export type ProviderPolicyChannel = "native-hooks" | "input-preflight" | "none";
export type ProviderMetricsChannel = "transcript" | "pty" | "none";

export interface ProviderCapabilities {
  /** Fresh terminal only. No launch arguments, provider resume or workflow steps. */
  interactiveOnly?: boolean;
  nativeHooks: boolean;
  supportsDangerousMode: boolean;
  supportsModelSwitch: boolean;
  supportsTranscriptTailing: boolean;
  supportsTmuxAdoption: boolean;
  policyChannel: ProviderPolicyChannel;
  metricsChannel: ProviderMetricsChannel;
}

export interface ProviderResumeCommandHints {
  /** Command previews use "{id}" for the provider session ID. */
  resume: string;
  fork?: string;
  idPlaceholder?: string;
}

export interface ProviderLaunchHints {
  dangerousModeFlags: string[];
  resumeCommands?: ProviderResumeCommandHints;
}

/** Public provider metadata returned by GET /providers. */
export interface ProviderInfo {
  id: ProviderId;
  label: string;
  runtime: "tmux" | "pty";
  capabilities: ProviderCapabilities;
  launchHints?: ProviderLaunchHints;
  /** Snapshot of the daemon's PATH. Authentication and provider health are not checked. */
  availability?: { command: string; onPath: boolean; tmuxOnPath: boolean };
}

export type SessionStatus =
  "STARTING" | "RUNNING" | "NEEDS_PERMISSION" | "NEEDS_INPUT" | "STOPPED" | "CRASHED";

export type BillingMode = "subscription" | "api";

export interface SessionHandle {
  id: string;
  provider: ProviderId;
  cwd: string;
  /** Library tags are included in list snapshots, independent of runtime metadata. */
  tags?: string[];
  status: SessionStatus;
  createdAt: Date;
  updatedAt: Date;
  pid?: number;
  ptyRows?: number;
  ptyCols?: number;
  transcriptPath?: string;
  metadata?: Record<string, unknown>;
}

export interface StartSessionOptions {
  id: string;
  cwd: string;
  env: Record<string, string>;
  args?: string[];
  model?: string;
  billingMode?: BillingMode;
  dangerousMode?: boolean;
}

export interface Provider {
  id: ProviderId;

  startSession(opts: StartSessionOptions): Promise<SessionHandle>;
  sendText(sessionId: string, text: string): Promise<void>;
  sendKeys(sessionId: string, keys: string[]): Promise<void>;
  stopSession(sessionId: string): Promise<void>;

  onEvent(cb: (evt: ProviderEvent) => void): void;

  // Optional: Model selection (supported by claude-code)
  switchModel?(sessionId: string, model: string): Promise<void>;
  getCurrentModel?(sessionId: string): string | undefined;
}

export interface ProviderEvent {
  sessionId: string;
  type: string;
  timestamp: Date;
  payload: unknown;
}
