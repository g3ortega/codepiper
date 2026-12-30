import type { ProviderInfo } from "../../../core";
import type { LaunchModel } from "../../../core/src/launchModel";

export type {
  ProviderCapabilities,
  ProviderLaunchHints,
  ProviderMetricsChannel,
  ProviderPolicyChannel,
  ProviderResumeCommandHints,
} from "../../../core";

export interface ProviderPrepareSessionArgs {
  sessionId: string;
  runtimeDir: string;
  socketPath: string;
  secret: string;
}

export interface ProviderPrepareSessionResult {
  settingsPath?: string;
  cleanupArtifacts?: string[];
}

export type ProviderResumeMode = "resume" | "fork";

export interface ProviderResumeTarget {
  providerSessionId: string;
  mode?: ProviderResumeMode;
  /** The CLI reserved this ID but saved nothing under it. */
  unused?: boolean;
  /** Claude's own background job that still runs the conversation. */
  backgroundJob?: string;
}

export interface ProviderBuildCommandArgs extends LaunchModel {
  sessionId: string;
  settingsPath?: string;
  providerArgs: string[];
  dangerousMode: boolean;
  providerResume?: ProviderResumeTarget;
  codexHostAccessProfileEnabled?: boolean;
}

export interface ProviderDefinition extends ProviderInfo {
  prepareSession?: (args: ProviderPrepareSessionArgs) => Promise<ProviderPrepareSessionResult>;
  buildCommand: (args: ProviderBuildCommandArgs) => string[];
}
