import type { KnownProviderId, ProviderInfo } from "@codepiper/core";
import { availability, providerBlocker } from "../../lib/providerAvailability";

const ordered: KnownProviderId[] = ["codex", "opencode", "claude-code"];

export function runProviders(catalog: readonly ProviderInfo[], preferred?: string) {
  const choices = ordered.map((id) => {
    const entry = catalog.find((item) => item.id === id);
    const blocked = entry ? providerBlocker(entry) : "Provider unavailable on this daemon.";
    return { id, blocked, verified: !!entry && availability(entry) === "ready" };
  });
  const available = choices
    .filter((item) => !item.blocked)
    .sort((a, b) => Number(b.verified) - Number(a.verified))
    .map((item) => item.id);
  const first = choices.find(({ id }) => id === preferred)?.id ?? available[0] ?? choices[0].id;
  return {
    choices,
    pair: [first, available.find((id) => id !== first) ?? first],
    add: (selected: KnownProviderId[]) => available.find((id) => !selected.includes(id)) ?? first,
    canLaunch: available.length > 0,
  };
}
