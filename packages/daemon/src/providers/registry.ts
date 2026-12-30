import {
  type KnownProviderId,
  PROVIDER_INFO,
  type ProviderId,
  SUPPORTED_PROVIDERS,
} from "../../../core";
import {
  CLAUDE_EFFORTS,
  CODEX_EFFORTS,
  type LaunchModel,
  launchModelArgs,
  launchModelError,
} from "../../../core/src/launchModel";
import { generateOverlaySettings } from "../../../providers/claude-code/src/overlaySettings";
import { buildCodexCommand } from "./codexCommand";
import type { ProviderDefinition, ProviderResumeTarget } from "./types";

const PROVIDERS: Record<KnownProviderId, ProviderDefinition> = {
  "claude-code": {
    ...PROVIDER_INFO["claude-code"],
    launchHints: {
      model: { efforts: CLAUDE_EFFORTS, fallbacks: true },
      ...PROVIDER_INFO["claude-code"].launchHints,
    },
    prepareSession: ({ runtimeDir, ...options }) =>
      generateOverlaySettings({ ...options, outputDir: runtimeDir }),
    buildCommand(args) {
      const command = ["claude"];
      const resume = args.providerResume;
      if (resume && !resume.unused) {
        command.push("--resume", resume.providerSessionId);
        if (resume.mode === "fork") {
          command.push("--fork-session");
        }
      } else {
        command.push("--session-id", resume?.providerSessionId ?? args.sessionId);
      }
      if (args.dangerousMode) {
        command.push("--dangerously-skip-permissions");
      }
      if (args.settingsPath) {
        command.push("--settings", args.settingsPath);
      }
      command.push(...launchModelArgs("claude-code", args), ...args.providerArgs);
      if (!resume?.backgroundJob) return command;
      // Claude refuses to resume a conversation that a job of its own still runs.
      const script = 'claude stop "$0" >/dev/null 2>&1; exec "$@"';
      return ["/bin/sh", "-c", script, resume.backgroundJob, ...command];
    },
  },
  codex: {
    ...PROVIDER_INFO.codex,
    launchHints: {
      model: { efforts: CODEX_EFFORTS, bundled: true },
      ...PROVIDER_INFO.codex.launchHints,
    },
    buildCommand: buildCodexCommand,
  },
  opencode: {
    ...PROVIDER_INFO.opencode,
    buildCommand() {
      // Keep the server local to this terminal instead of joining a shared service.
      return ["opencode", "--standalone"];
    },
  },
};

export function getProviderLaunchError(
  provider: ProviderDefinition,
  options: LaunchModel & {
    args?: string[];
    dangerousMode?: boolean;
    providerResume?: ProviderResumeTarget;
  }
): string | undefined {
  if (options.dangerousMode && !provider.capabilities.supportsDangerousMode) {
    return `dangerousMode is not supported for provider ${provider.id}`;
  }
  if (provider.capabilities.interactiveOnly) {
    if (options.args?.length) {
      return `${provider.label} starts interactively. Remove provider arguments (args).`;
    }
    if (options.providerResume !== undefined) {
      return `providerResume is not supported for ${provider.label}. Open a new terminal to select a conversation.`;
    }
  }
  return launchModelError(provider.id, options, options.args ?? []);
}

export function providerCommand(id: ProviderId): string {
  return id === "claude-code" ? "claude" : id;
}

export function isProviderId(value: string): value is KnownProviderId {
  return SUPPORTED_PROVIDERS.includes(value as KnownProviderId);
}

export function getProviderDefinition(providerId: ProviderId): ProviderDefinition {
  const definition = PROVIDERS[providerId as KnownProviderId];
  if (!definition) {
    throw new Error(`Unsupported provider: ${providerId}`);
  }
  return definition;
}

export function listProviderDefinitions(): ProviderDefinition[] {
  return Object.values(PROVIDERS);
}
