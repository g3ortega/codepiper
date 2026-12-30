import { describe, expect, test } from "bun:test";
import { buildCodexCommand } from "./codexCommand";
import type { ProviderBuildCommandArgs } from "./types";

const build = (change: Partial<ProviderBuildCommandArgs> = {}) =>
  buildCodexCommand({
    sessionId: "s1",
    providerArgs: ["--model", "gpt-5"],
    dangerousMode: false,
    ...change,
  });

describe("codexCommand", () => {
  test("builds codex command with optional dangerous mode flag", () => {
    expect(build()).toEqual(["codex", "--model", "gpt-5"]);
    expect(build({ dangerousMode: true })).toEqual([
      "codex",
      "--dangerously-bypass-approvals-and-sandbox",
      "--model",
      "gpt-5",
    ]);
  });

  test("builds codex command with host-access runtime profile", () => {
    expect(build({ codexHostAccessProfileEnabled: true })).toEqual([
      "codex",
      "--sandbox",
      "danger-full-access",
      "-a",
      "on-request",
      "--model",
      "gpt-5",
    ]);
  });

  test("builds codex resume command", () => {
    const resumed = build({
      codexHostAccessProfileEnabled: true,
      providerResume: { providerSessionId: "session-abc", mode: "resume" },
    });

    expect(resumed).toEqual([
      "codex",
      "--sandbox",
      "danger-full-access",
      "-a",
      "on-request",
      "resume",
      "--model",
      "gpt-5",
      "session-abc",
    ]);
  });

  test("builds codex fork command with dangerous mode", () => {
    const forked = build({
      dangerousMode: true,
      codexHostAccessProfileEnabled: true,
      providerResume: { providerSessionId: "session-abc", mode: "fork" },
    });

    expect(forked).toEqual([
      "codex",
      "--dangerously-bypass-approvals-and-sandbox",
      "fork",
      "--model",
      "gpt-5",
      "session-abc",
    ]);
  });
});
