import type { ProviderId, ProviderInfo } from "../types/api";

export type Availability = "ready" | "unknown" | "cli" | "tmux" | "both";

export function availability(provider: ProviderInfo): Availability {
  const check = provider.availability;
  if (!check) return "unknown";
  if (!check.tmuxOnPath) return check.onPath ? "tmux" : "both";
  return check.onPath ? "ready" : "cli";
}

export function chooseProvider(options: readonly ProviderInfo[], explicit?: ProviderId) {
  if (explicit !== undefined) return options.find((option) => option.id === explicit);
  return (
    options.find((option) => availability(option) === "ready") ??
    options.find((option) => availability(option) === "unknown") ??
    options[0]
  );
}

export function providerBlocker(provider?: ProviderInfo): string | null {
  if (!provider?.availability) return null;
  const command = provider.availability.command;
  const name = /^[a-zA-Z0-9_.-]+$/.test(command) ? command : provider.label;
  switch (availability(provider)) {
    case "both":
      return `${name} and tmux are missing from the daemon’s PATH.`;
    case "tmux":
      return "tmux is missing from the daemon’s PATH.";
    case "cli":
      return `${name} is missing from the daemon’s PATH.`;
    default:
      return null;
  }
}
