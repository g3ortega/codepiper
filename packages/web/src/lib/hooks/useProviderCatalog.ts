import { api } from "../api";
import { FALLBACK_PROVIDER_OPTIONS } from "../providerCapabilities";
import { useLaunchCheck } from "./useLaunchCheck";

async function readProviders(signal: AbortSignal) {
  try {
    const { providers } = await api.getProviders(signal);
    if (!providers?.length) return FALLBACK_PROVIDER_OPTIONS;
    return providers.map((provider) => {
      const check = provider.availability;
      if (!check || /^[a-zA-Z0-9_.-]+$/.test(check.command)) return provider;
      return { ...provider, availability: { ...check, command: provider.label } };
    });
  } catch (reason) {
    if ((reason as { status?: number })?.status === 404) return FALLBACK_PROVIDER_OPTIONS;
    throw reason;
  }
}

export function useProviderCatalog() {
  const { data, ...check } = useLaunchCheck(readProviders);
  return { ...check, providers: data ?? FALLBACK_PROVIDER_OPTIONS };
}
