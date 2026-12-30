import { expect, test } from "bun:test";
import { FALLBACK_PROVIDER_OPTIONS } from "../../lib/providerCapabilities";
import { runProviders } from "./runProviders";

function installed(...commands: string[]) {
  return FALLBACK_PROVIDER_OPTIONS.map((p) => ({
    ...p,
    availability: {
      onPath: commands.includes(p.id),
      command: p.id,
      tmuxOnPath: commands.includes("tmux"),
    },
  }));
}

test("offers installed commands first, including a repeated provider when only one works", () => {
  const pair = runProviders(installed("tmux", "opencode"));
  expect(pair.pair).toEqual(["opencode", "opencode"]);
  expect(pair.add(pair.pair)).toBe("opencode");
  const mixed = runProviders(installed("tmux", "claude-code", "opencode"));
  expect(mixed.pair).toEqual(["opencode", "claude-code"]);
  expect(mixed.add(mixed.pair)).toBe("opencode");
  expect(mixed.choices.find((c) => c.id === "codex")?.blocked).toContain("codex");
  expect(runProviders(installed("codex")).canLaunch).toBeFalse();
});

test("keeps a legacy daemon usable and omits unsupported providers", () => {
  const legacy = runProviders(FALLBACK_PROVIDER_OPTIONS);
  expect(legacy.pair).toEqual(["codex", "opencode"]);
  expect(legacy.add(legacy.pair)).toBe("claude-code");
  const subset = runProviders(FALLBACK_PROVIDER_OPTIONS.slice(0, 1));
  expect(subset.pair).toEqual(["claude-code", "claude-code"]);
  expect(subset.choices.filter((item) => item.blocked)).toHaveLength(2);
});

test("keeps the chosen provider visible even when its command needs attention", () => {
  const ready = installed("tmux", "codex", "opencode");
  expect(runProviders(ready, "opencode").pair).toEqual(["opencode", "codex"]);
  const blocked = runProviders(ready, "claude-code");
  expect(blocked.pair).toEqual(["claude-code", "codex"]);
  expect(blocked.choices.find((option) => option.id === blocked.pair[0])?.blocked).toBeTruthy();
  expect(runProviders(ready, "unknown").pair).toEqual(["codex", "opencode"]);
});
