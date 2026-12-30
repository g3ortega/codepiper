import type { ProviderInfo } from "../../../core";
import type { LaunchModel } from "../../../core/src/launchModel";

export interface ProviderPrepareSessionArgs {
  sessionId: string;
  runtimeDir: string;
  socketPath: string;
  secret: string;
}

export interface ProviderResumeTarget {
  providerSessionId: string;
  mode?: "resume" | "fork";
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
  /** Writes the files that the CLI needs and returns the path of its settings. */
  prepareSession?: (args: ProviderPrepareSessionArgs) => Promise<string>;
  buildCommand: (args: ProviderBuildCommandArgs) => string[];
}
