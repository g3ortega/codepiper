import { describe, expect, test } from "bun:test";
import { availability, chooseProvider, providerBlocker } from "../../lib/providerAvailability";
import { getProviderInfo } from "../../lib/providerCapabilities";
import { modelChoices, parallelModels } from "./modelChoice";
import {
  creationFailure,
  defaultOptions,
  directoryIssue,
  parseArgsInput,
  prepareLaunch,
} from "./sessionLaunch";

const codex = getProviderInfo("codex");
const openCode = getProviderInfo("opencode");
const absent = { ...codex, availability: { command: "codex", onPath: false, tmuxOnPath: true } };
const present = {
  ...openCode,
  availability: { command: "opencode", onPath: true, tmuxOnPath: true },
};

describe("provider availability", () => {
  test("defaults to an installed command, retains explicit choices and accepts older daemons", () => {
    expect(chooseProvider([absent, present])).toBe(present);
    expect(chooseProvider([absent, present], "codex")).toBe(absent);
    expect(chooseProvider([present], "codex")).toBeUndefined();
    expect(chooseProvider([absent, openCode])).toBe(openCode);
    expect(chooseProvider([codex, openCode])).toBe(codex);
    expect(chooseProvider([])).toBeUndefined();
    expect(availability(codex)).toBe("unknown");
    expect(providerBlocker(codex)).toBeNull();
    expect(providerBlocker(present)).toBeNull();
    expect(providerBlocker(absent)).toContain("codex");
  });

  test("separates missing CLI and tmux without exposing a binary path", () => {
    const tmux = { ...present, availability: { ...present.availability, tmuxOnPath: false } };
    expect(availability(tmux)).toBe("tmux");
    expect(providerBlocker(tmux)).toContain("tmux");
    const both = {
      ...tmux,
      availability: { ...tmux.availability, onPath: false, command: "/private/bin/opencode" },
    };
    expect(availability(both)).toBe("both");
    expect(providerBlocker(both)).toContain("OpenCode and tmux");
    expect(providerBlocker(both)).not.toContain("/private");
  });
});

describe("session launch settings", () => {
  test("validates absolute daemon paths without normalizing spaces", () => {
    expect(directoryIssue("")).toBeUndefined();
    expect(directoryIssue("/work/project folder")).toBeUndefined();
    for (const path of [
      "~/repo",
      "relative",
      "/tmp/../project",
      "/test\0",
      `/${"a".repeat(4096)}`,
    ]) {
      expect(directoryIssue(path)).toBeTruthy();
    }
  });

  test("preserves quotes and escaped spaces and rejects unfinished arguments", () => {
    expect(parseArgsInput('--name "hello world" task\\ notes')).toEqual({
      args: ["--name", "hello world", "task notes"],
    });
    expect(parseArgsInput('--name "oops').error).toBeTruthy();
    expect(parseArgsInput('--value "" " " end\\ ').args).toEqual(["--value", "", " ", "end "]);
    expect(parseArgsInput("arg ".repeat(101)).error).toContain("100 arguments");
    expect(parseArgsInput("x".repeat(10_241)).error).toContain("10,240");
  });

  test("a provider permission flag in arguments requires the explicit mode control", () => {
    const flag = codex.launchHints?.dangerousModeFlags?.[0];
    expect(flag).toBeTruthy();
    for (const args of [String(flag), `"${flag}"`, `${flag}=true`]) {
      expect(prepareLaunch(codex, "/work", { ...defaultOptions, args }).argsError).toContain(
        "Dangerous Mode"
      );
    }
  });

  test("only includes options supported by the chosen provider and launch mode", () => {
    const path = "/work/example project";
    const opts = {
      mode: "fork" as const,
      resumeId: " thread ",
      args: '--label "short test"',
      dangerous: true,
      envSetIds: ["selected-id"],
      worktree: { branch: " feature ", createBranch: true, keep: true },
    };
    expect(prepareLaunch(codex, path, opts).request).toEqual({
      provider: "codex",
      cwd: path,
      dangerousMode: true,
      envSetIds: ["selected-id"],
      args: ["--label", "short test"],
      providerResume: { mode: "fork", providerSessionId: "thread" },
    });
    const basic = prepareLaunch(openCode, path, { ...opts, args: '"invalid' });
    expect(basic.argsError).toBeUndefined();
    expect(basic.request).toEqual({
      provider: "opencode",
      cwd: path,
      dangerousMode: false,
      envSetIds: ["selected-id"],
      worktree: { branch: "feature", createBranch: true, keep: true },
    });
    expect(prepareLaunch(codex, path, defaultOptions).request).toEqual({
      provider: "codex",
      cwd: path,
      dangerousMode: false,
    });
  });

  test("fallback models are read as a list and only Claude Code accepts them", () => {
    const options = { ...defaultOptions, fallbacks: " sonnet, haiku ," };
    const { request, modelError } = prepareLaunch(getProviderInfo("claude-code"), "/w", options);
    expect(request.fallbackModels).toEqual(["sonnet", "haiku"]);
    expect(modelError).toBeUndefined();
    expect(prepareLaunch(codex, "/w", options).modelError).toContain("Claude Code");
    expect(prepareLaunch(codex, "/w", { ...options, fallbacks: " " }).modelError).toBeUndefined();
  });

  test("an ambiguous failure prompts reconciliation and never exposes raw launch arguments", () => {
    for (const status of [0, 408, 503]) {
      expect(creationFailure({ status, message: "private launch command" })).toContain(
        "Check Sessions"
      );
    }
    expect(creationFailure({ status: 400, message: "private launch command" })).not.toContain(
      "private launch command"
    );
    expect(creationFailure({ status: 401 })).toContain("Sign in");
  });
});

test("older daemons cannot silently drop model requests or use an unsupported effort", () => {
  const saved = { model: "example", effort: "high" };
  expect(modelChoices(codex, saved, []).error).toContain("daemon");
  const hints = {
    ...codex,
    launchHints: { model: { efforts: ["high", "medium"], bundled: true }, dangerousModeFlags: [] },
  };
  expect(modelChoices(hints, saved, [{ id: "example", efforts: ["medium"] }]).error).toContain(
    "effort"
  );
  expect(modelChoices(hints, saved, []).error).toBeUndefined();
  const levels = { ...hints.launchHints.model, efforts: ["high", "persistent"] };
  const persistent = { ...hints, launchHints: { ...hints.launchHints, model: levels } };
  expect(modelChoices(persistent, {}, []).efforts).toEqual(["high"]);
  expect(
    modelChoices(persistent, saved, [{ id: "example", efforts: ["persistent"] }]).efforts
  ).toEqual(["persistent"]);
  expect(parallelModels([null, {}], 3)).toEqual({});
  expect(parallelModels([null, saved], 3)).toEqual({ models: [null, saved, null] });
  expect(
    prepareLaunch(hints, "/tmp", { ...defaultOptions, choice: saved, args: "--model=another" })
      .modelError
  ).toContain("overrides");
});
