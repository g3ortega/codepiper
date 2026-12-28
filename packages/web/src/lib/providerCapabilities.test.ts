import { describe, expect, test } from "bun:test";
import type { ProviderInfo } from "../types/api";
import {
  canResumeProviderSession,
  DEFAULT_SESSION_DETAIL_TABS,
  describeProvider,
  FALLBACK_PROVIDER_OPTIONS,
  getProviderCapabilityLabels,
  getProviderInfo,
  getSessionDetailTabsByCapabilities,
  getSessionDetailTabsForProvider,
  supportsSessionHistoryViews,
} from "./providerCapabilities";
import { getProviderPresentation } from "./providerPresentation";

describe("providerCapabilities", () => {
  test("uses fallback provider definitions when API metadata is unavailable", () => {
    const codex = getProviderInfo("codex");
    expect(codex.label).toBe("Codex");
    expect(codex.capabilities.nativeHooks).toBe(false);
    expect(codex.capabilities.policyChannel).toBe("input-preflight");
    expect(codex.launchHints?.dangerousModeFlags).toEqual([
      "--dangerously-bypass-approvals-and-sandbox",
    ]);
  });

  test("offers OpenCode as an interactive terminal with live recovery only", () => {
    const provider = getProviderInfo("opencode");
    expect(provider.label).toBe("OpenCode");
    expect(getProviderPresentation(provider.id).label).toBe(provider.label);
    expect(provider.capabilities).toEqual({
      interactiveOnly: true,
      nativeHooks: false,
      supportsDangerousMode: false,
      supportsModelSwitch: false,
      supportsTranscriptTailing: false,
      supportsTmuxAdoption: true,
      policyChannel: "input-preflight",
      metricsChannel: "none",
    });
    expect(provider.launchHints).toEqual({ dangerousModeFlags: [] });
    expect(describeProvider(provider)).toContain("interactive terminal");
    expect(getProviderCapabilityLabels(provider)).toEqual([
      "No native hooks",
      "Input checks",
      "No metrics",
    ]);
    expect(getSessionDetailTabsForProvider("opencode")).toEqual(["terminal", "git", "policies"]);
    expect(canResumeProviderSession({ id: "test", provider: "opencode", status: "STOPPED" })).toBe(
      false
    );
    expect(canResumeProviderSession({ id: "test", provider: "codex", status: "CRASHED" })).toBe(
      false
    );
    expect(
      canResumeProviderSession({
        id: "test",
        provider: "codex",
        status: "CRASHED",
        metadata: { providerSession: { mode: "resume", id: "confirmed" } },
      })
    ).toBe(true);
    for (const provider of ["codex", "claude-code"] as const) {
      expect(
        canResumeProviderSession({
          id: "test",
          provider,
          status: "STOPPED",
          metadata: { providerSession: { id: "parent", mode: "fork" } },
        })
      ).toBe(false);
      expect(
        canResumeProviderSession({
          id: "test",
          provider,
          status: "STOPPED",
          metadata: { providerSession: { parentId: "parent", mode: "fork" } },
        })
      ).toBe(false);
    }
    expect(
      canResumeProviderSession({ id: "original", provider: "claude-code", status: "STOPPED" })
    ).toBe(true);
    expect(
      canResumeProviderSession({ id: "test", provider: "claude-code", status: "RUNNING" })
    ).toBe(false);
  });

  test("formats unknown providers and defaults to safe capabilities", () => {
    const unknown = getProviderInfo("new-provider");
    expect(unknown.id).toBe("new-provider");
    expect(unknown.label).toBe("New Provider");
    expect(unknown.capabilities.nativeHooks).toBe(false);
    expect(unknown.capabilities.supportsTranscriptTailing).toBe(false);
    expect(getProviderCapabilityLabels(unknown)).toContain("No policy checks");
  });

  test("returns full session-detail tabs when hooks/transcript capabilities are available", () => {
    const claude = FALLBACK_PROVIDER_OPTIONS.find((provider) => provider.id === "claude-code");
    expect(claude).toBeDefined();
    if (!claude) {
      throw new Error("Expected claude-code fallback provider");
    }

    const tabs = getSessionDetailTabsByCapabilities(claude.capabilities);
    expect(tabs).toEqual(DEFAULT_SESSION_DETAIL_TABS);
  });

  test("hides logs/events tabs for providers without hooks/transcript channels", () => {
    const codex = FALLBACK_PROVIDER_OPTIONS.find((provider) => provider.id === "codex");
    expect(codex).toBeDefined();
    if (!codex) {
      throw new Error("Expected codex fallback provider");
    }

    const tabs = getSessionDetailTabsByCapabilities(codex.capabilities);
    expect(tabs).toEqual(["terminal", "git", "policies"]);
    expect(supportsSessionHistoryViews(codex.capabilities)).toBe(false);
  });

  test("prefers server-reported capabilities over fallback assumptions", () => {
    const providers: ProviderInfo[] = [
      {
        id: "codex",
        label: "Codex",
        runtime: "tmux",
        capabilities: {
          nativeHooks: true,
          supportsDangerousMode: true,
          supportsModelSwitch: false,
          supportsTranscriptTailing: false,
          supportsTmuxAdoption: true,
          policyChannel: "native-hooks",
          metricsChannel: "pty",
        },
      },
    ];

    const tabs = getSessionDetailTabsForProvider("codex", providers);
    expect(tabs).toEqual(DEFAULT_SESSION_DETAIL_TABS);
  });
});
