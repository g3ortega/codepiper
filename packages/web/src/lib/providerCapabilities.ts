import { resumeTarget } from "@codepiper/core/src/providerSession.ts";
import { PROVIDER_INFO, SUPPORTED_PROVIDERS } from "@codepiper/core/src/types.ts";
import type { ProviderCapabilities, ProviderInfo, Session } from "../types/api";

export type SessionDetailTab = "terminal" | "git" | "policies" | "logs" | "events";

export const DEFAULT_SESSION_DETAIL_TABS: readonly SessionDetailTab[] = [
  "terminal",
  "git",
  "policies",
  "logs",
  "events",
] as const;

const CORE_SESSION_DETAIL_TABS: readonly SessionDetailTab[] = [
  "terminal",
  "git",
  "policies",
] as const;

const UNKNOWN_PROVIDER_CAPABILITIES: ProviderCapabilities = {
  nativeHooks: false,
  supportsDangerousMode: false,
  supportsTranscriptTailing: false,
  supportsTmuxAdoption: false,
  policyChannel: "none",
  metricsChannel: "none",
};

export const FALLBACK_PROVIDER_OPTIONS: readonly ProviderInfo[] = SUPPORTED_PROVIDERS.map(
  (id) => PROVIDER_INFO[id]
);

const FALLBACK_PROVIDER_MAP: Map<string, ProviderInfo> = new Map(
  FALLBACK_PROVIDER_OPTIONS.map((provider) => [provider.id, provider])
);

function formatProviderLabel(providerId: string): string {
  const clean = providerId.trim();
  if (clean.length === 0) {
    return "Provider";
  }
  return clean
    .split(/[-_]/g)
    .filter(Boolean)
    .map((part) => part[0]?.toUpperCase() + part.slice(1))
    .join(" ");
}

export function getProviderInfo(
  providerId: string,
  providers?: readonly ProviderInfo[]
): ProviderInfo {
  const fromServer = providers?.find((provider) => provider.id === providerId);
  if (fromServer) {
    return fromServer;
  }

  const fallback = FALLBACK_PROVIDER_MAP.get(providerId);
  if (fallback) {
    return fallback;
  }

  return {
    id: providerId,
    label: formatProviderLabel(providerId),
    runtime: "tmux",
    capabilities: UNKNOWN_PROVIDER_CAPABILITIES,
  };
}

export function describeProvider(provider: ProviderInfo): string {
  if (provider.capabilities.interactiveOnly) {
    return "Choose a model or reopen a conversation in the interactive terminal.";
  }
  if (provider.capabilities.nativeHooks) {
    return "Review tool requests and follow the conversation in CodePiper.";
  }
  if (provider.capabilities.policyChannel === "input-preflight") {
    return "CodePiper checks input before sending it to the terminal.";
  }
  return "Tmux session with limited policy and analytics integration.";
}

export function getProviderCapabilityLabels({ capabilities }: ProviderInfo): string[] {
  const policy = {
    "native-hooks": "Hook policy",
    "input-preflight": "Input checks",
    none: "No policy checks",
  };
  const metrics = {
    transcript: "Transcript metrics",
    pty: "PTY metrics",
    none: "No metrics",
  };
  return [
    capabilities.nativeHooks ? "Native hooks" : "No native hooks",
    policy[capabilities.policyChannel],
    metrics[capabilities.metricsChannel],
  ];
}

export function canResumeProviderSession(
  session: Pick<Session, "provider" | "status" | "id" | "metadata">,
  providers?: readonly ProviderInfo[]
): boolean {
  return (
    (session.status === "STOPPED" || session.status === "CRASHED") &&
    !getProviderInfo(session.provider, providers).capabilities.interactiveOnly &&
    !!resumeTarget(session)
  );
}

export function supportsSessionHistoryViews(capabilities: ProviderCapabilities): boolean {
  return capabilities.nativeHooks || capabilities.supportsTranscriptTailing;
}

export function getSessionDetailTabsByCapabilities(
  capabilities: ProviderCapabilities
): readonly SessionDetailTab[] {
  if (supportsSessionHistoryViews(capabilities)) {
    return DEFAULT_SESSION_DETAIL_TABS;
  }
  return CORE_SESSION_DETAIL_TABS;
}

export function getSessionDetailTabsForProvider(
  providerId: string,
  providers?: readonly ProviderInfo[]
): readonly SessionDetailTab[] {
  return getSessionDetailTabsByCapabilities(getProviderInfo(providerId, providers).capabilities);
}
