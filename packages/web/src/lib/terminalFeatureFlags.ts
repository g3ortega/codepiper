import type { DaemonTerminalFeaturesSettings } from "@/types/api";

function parseSwitch(value?: string | null): boolean | undefined {
  const word = value?.trim().toLowerCase() ?? "";
  if (["1", "true", "on", "yes", "enable", "enabled"].includes(word)) return true;
  if (["0", "false", "off", "no", "disable", "disabled"].includes(word)) return false;
  return undefined;
}

function resolveFlag(name: string, env: string | undefined, fallback: boolean): boolean {
  let override: boolean | undefined;
  try {
    override = parseSwitch(window.localStorage.getItem(`codepiper:feature:${name}`));
  } catch {
    // Storage can be unavailable in private tabs.
  }
  return override ?? parseSwitch(env) ?? fallback;
}

// Vite replaces each `import.meta.env` name as text, so they stay written out in full.
export function getTerminalFeatureFlags(daemon: DaemonTerminalFeaturesSettings | null) {
  return {
    wsPtyPaste: resolveFlag(
      "ws_pty_paste",
      import.meta.env.VITE_CODEPIPER_FEATURE_WS_PTY_PASTE,
      daemon?.wsPtyPasteEnabled ?? true
    ),
    latencyProbes: resolveFlag(
      "terminal_latency_probes",
      import.meta.env.VITE_CODEPIPER_FEATURE_TERMINAL_LATENCY_PROBES,
      daemon?.latencyProbesEnabled ?? true
    ),
    diagnosticsPanel: resolveFlag(
      "terminal_diagnostics",
      import.meta.env.VITE_CODEPIPER_FEATURE_TERMINAL_DIAGNOSTICS,
      daemon?.diagnosticsPanelEnabled ?? false
    ),
  };
}
