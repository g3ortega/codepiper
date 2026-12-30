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
  model?: { efforts: string[]; bundled?: boolean; fallbacks?: boolean };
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

/**
 * What the daemon and the dashboard both know about each provider. It has no `launchHints.model`:
 * the dashboard uses this table with an older daemon, and a model hint would show the model picker.
 */
export const PROVIDER_INFO = {
  "claude-code": {
    id: "claude-code",
    label: "Claude Code",
    runtime: "tmux",
    capabilities: {
      nativeHooks: true,
      supportsDangerousMode: true,
      supportsTranscriptTailing: true,
      supportsTmuxAdoption: true,
      policyChannel: "native-hooks",
      metricsChannel: "transcript",
    },
    launchHints: {
      dangerousModeFlags: ["--dangerously-skip-permissions"],
      resumeCommands: {
        resume: "claude --resume {id}",
        fork: "claude --resume {id} --fork-session",
        idPlaceholder: "claude session id",
      },
    },
  },
  codex: {
    id: "codex",
    label: "Codex",
    runtime: "tmux",
    capabilities: {
      nativeHooks: false,
      supportsDangerousMode: true,
      supportsTranscriptTailing: false,
      supportsTmuxAdoption: true,
      policyChannel: "input-preflight",
      metricsChannel: "pty",
    },
    launchHints: {
      dangerousModeFlags: ["--dangerously-bypass-approvals-and-sandbox"],
      resumeCommands: {
        resume: "codex resume {id}",
        fork: "codex fork {id}",
        idPlaceholder: "019c7285-ba64-7462-bbfc-4227f3e24e88",
      },
    },
  },
  opencode: {
    id: "opencode",
    label: "OpenCode",
    runtime: "tmux",
    capabilities: {
      interactiveOnly: true,
      nativeHooks: false,
      supportsDangerousMode: false,
      supportsTranscriptTailing: false,
      supportsTmuxAdoption: true,
      policyChannel: "input-preflight",
      metricsChannel: "none",
    },
    launchHints: { dangerousModeFlags: [] },
  },
} satisfies Record<KnownProviderId, ProviderInfo>;

export type SessionStatus =
  "STARTING" | "RUNNING" | "NEEDS_PERMISSION" | "NEEDS_INPUT" | "STOPPED" | "CRASHED";

/** The statuses of a session that has not ended. */
export const ACTIVE_SESSION_STATUSES: readonly SessionStatus[] = [
  "STARTING",
  "RUNNING",
  "NEEDS_INPUT",
  "NEEDS_PERMISSION",
];

/** What the CLI does now. `status` says whether its terminal runs. */
export interface SessionActivity {
  /** `unknown` means that this CLI sends no signals, or none yet. */
  state: "working" | "ready" | "waiting" | "failed" | "unknown";
  since: string;
}

/** What the CLI reported last, which can differ from the choice at launch. */
export interface ObservedModel {
  model?: string;
  effort?: string;
  at: string;
}

export type BillingMode = "subscription" | "api";

export interface SessionHandle {
  id: string;
  provider: ProviderId;
  cwd: string;
  /** Library tags are included in list snapshots, independent of runtime metadata. */
  tags?: string[];
  kept?: boolean;
  status: SessionStatus;
  createdAt: Date;
  updatedAt: Date;
  pid?: number;
  ptyRows?: number;
  ptyCols?: number;
  transcriptPath?: string;
  metadata?: Record<string, unknown>;
  /** Only while the terminal runs. */
  activity?: SessionActivity;
  observed?: ObservedModel;
}

export interface ProviderEvent {
  sessionId: string;
  type: string;
  timestamp: Date;
  payload: unknown;
}
