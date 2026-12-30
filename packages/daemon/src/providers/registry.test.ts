import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getProviderDefinition, isProviderId, listProviderDefinitions } from "./registry";

describe("provider registry command builders", () => {
  test("keeps model choices on a provider fork alongside policy flags and ordinary arguments", () => {
    const args = {
      sessionId: "session",
      providerArgs: ["--verbose"],
      dangerousMode: true,
      providerResume: { providerSessionId: "previous", mode: "fork" as const },
      model: "example",
      effort: "high",
    };
    expect(getProviderDefinition("claude-code").buildCommand(args)).toEqual([
      "claude",
      "--resume",
      "previous",
      "--fork-session",
      "--dangerously-skip-permissions",
      "--model",
      "example",
      "--effort",
      "high",
      "--verbose",
    ]);
    expect(
      getProviderDefinition("codex").buildCommand({ ...args, providerArgs: ["--no-alt-screen"] })
    ).toEqual([
      "codex",
      "--dangerously-bypass-approvals-and-sandbox",
      "fork",
      "--model",
      "example",
      "-c",
      'model_reasoning_effort="high"',
      "--no-alt-screen",
      "previous",
    ]);
  });

  test("builds claude command with dangerous mode", () => {
    const claude = getProviderDefinition("claude-code");
    const command = claude.buildCommand({
      sessionId: "session-1",
      settingsPath: "/tmp/session-1.json",
      providerArgs: ["--model", "opus"],
      dangerousMode: true,
    });

    expect(command).toEqual([
      "claude",
      "--session-id",
      "session-1",
      "--dangerously-skip-permissions",
      "--settings",
      "/tmp/session-1.json",
      "--model",
      "opus",
    ]);
  });

  test("stops the job of Claude that still runs a conversation before it resumes it", () => {
    const command = getProviderDefinition("claude-code").buildCommand({
      sessionId: "session-1",
      providerArgs: [],
      dangerousMode: false,
      providerResume: { providerSessionId: "moved", backgroundJob: "4535f46b" },
    });
    const dir = mkdtempSync(join(tmpdir(), "codepiper-claude-"));
    try {
      const log = join(dir, "log");
      writeFileSync(join(dir, "claude"), '#!/bin/sh\necho "$@" >>"$LOG"\nexit 1\n', {
        mode: 0o755,
      });
      Bun.spawnSync(command, { env: { PATH: `${dir}:/usr/bin:/bin`, LOG: log } });
      expect(readFileSync(log, "utf8")).toBe("stop 4535f46b\n--resume moved\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("builds claude resume command", () => {
    const claude = getProviderDefinition("claude-code");
    const command = claude.buildCommand({
      sessionId: "session-1",
      settingsPath: "/tmp/session-1.json",
      providerArgs: ["--model", "sonnet"],
      dangerousMode: false,
      providerResume: {
        providerSessionId: "provider-session-9",
        mode: "resume",
      },
    });

    expect(command).toEqual([
      "claude",
      "--resume",
      "provider-session-9",
      "--settings",
      "/tmp/session-1.json",
      "--model",
      "sonnet",
    ]);
  });

  test("builds claude fork command", () => {
    const claude = getProviderDefinition("claude-code");
    const command = claude.buildCommand({
      sessionId: "session-1",
      settingsPath: undefined,
      providerArgs: [],
      dangerousMode: false,
      providerResume: {
        providerSessionId: "provider-session-9",
        mode: "fork",
      },
    });

    expect(command).toEqual(["claude", "--resume", "provider-session-9", "--fork-session"]);
  });

  test("launches OpenCode in its own interactive server without provider overlays", () => {
    const provider = getProviderDefinition("opencode");
    expect(provider.prepareSession).toBeUndefined();
    expect(
      provider.buildCommand({
        sessionId: "session-1",
        providerArgs: [],
        dangerousMode: false,
        codexHostAccessProfileEnabled: true,
      })
    ).toEqual(["opencode", "--standalone"]);
  });

  test("validates provider IDs", () => {
    expect(isProviderId("claude-code")).toBe(true);
    expect(isProviderId("codex")).toBe(true);
    expect(isProviderId("opencode")).toBe(true);
    expect(isProviderId("future-provider")).toBe(false);
  });

  test("lists the providers in the order that people see", () => {
    expect(listProviderDefinitions().map(({ id }) => id)).toEqual([
      "claude-code",
      "codex",
      "opencode",
    ]);
  });

  test("throws a clear error for unsupported providers", () => {
    expect(() => getProviderDefinition("future-provider")).toThrow("Unsupported provider");
  });
});
