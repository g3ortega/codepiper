import { describe, expect, test } from "bun:test";
import {
  isModelId,
  launchModelArgs,
  launchModelError,
  reportedModel,
  splitModelArgs,
} from "./launchModel";

describe("provider model selection", () => {
  test("accepts current aliases, context suffixes and namespaced IDs without hard-coding releases", () => {
    for (const model of [
      "sonnet",
      "opusplan",
      "sonnet[1m]",
      "provider/model:version",
      "my-model.v1@latest",
      "m".repeat(128),
    ]) {
      expect(isModelId(model)).toBe(true);
    }
    for (const model of [
      "",
      "--version",
      "m".repeat(129),
      "model\nmore",
      "two words",
      "a[tool]",
      "a;exit",
      "$(cmd)",
      true,
      null,
      1,
      [],
      {},
    ]) {
      expect(isModelId(model)).toBe(false);
    }
  });

  test("keeps every model argument separate and leaves effort optional", () => {
    expect(launchModelArgs("claude-code", { model: "opus", effort: "max" })).toEqual([
      "--model",
      "opus",
      "--effort",
      "max",
    ]);
    expect(launchModelArgs("codex", { effort: "high" })).toEqual([
      "-c",
      'model_reasoning_effort="high"',
    ]);
    expect(launchModelArgs("codex", { model: "example" })).toEqual(["--model", "example"]);
    expect(launchModelArgs("claude-code", {})).toEqual([]);
    expect(launchModelError("codex", { effort: "ultra" })).toBeUndefined();
    expect(launchModelError("claude-code", { effort: "ultra" })).toContain("effort");
    expect(launchModelError("opencode", { model: "example" })).toContain("/models");
    expect(launchModelError("other", { model: "example" })).toBeDefined();
  });

  test("fallback models are up to three valid names, in order, for Claude Code only", () => {
    const fallbackModels = ["sonnet", "opus[1m]", "haiku"];
    expect(
      launchModelError("claude-code", { fallbackModels }, ["--model", "opus"])
    ).toBeUndefined();
    expect(launchModelArgs("claude-code", { fallbackModels })).toEqual([
      "--fallback-model",
      "sonnet,opus[1m],haiku",
    ]);
    expect(launchModelError("claude-code", { fallbackModels }, ["--fallback-model=a"])).toContain(
      "--fallback-model"
    );
    for (const names of [[], ["a", "b", "c", "d"], ["a,b"], [""], "sonnet"])
      expect(launchModelError("claude-code", { fallbackModels: names as string[] })).toContain(
        "one to three"
      );
    for (const provider of ["codex", "opencode"])
      expect(launchModelError(provider, { fallbackModels })).toBeDefined();
  });

  test("takes the model and effort out of raw arguments and keeps the rest in order", () => {
    expect(
      splitModelArgs("codex", ["--search", "-mfirst", "-c", "model='second'", "-c", "a.b=1"])
    ).toEqual({ choice: { model: "second" }, args: ["--search", "-c", "a.b=1"] });
    expect(splitModelArgs("codex", ['--config=model_reasoning_effort = "high"'])).toEqual({
      choice: { effort: "high" },
      args: [],
    });
    expect(
      splitModelArgs("claude-code", ["--effort=max", "-c", "--model", "opus", "--verbose"])
    ).toEqual({ choice: { model: "opus", effort: "max" }, args: ["-c", "--verbose"] });
  });

  test("preserves legacy raw launches but prevents competing overrides", () => {
    for (const args of [
      ["--model", "other"],
      ["--model=other"],
      ["-m", "other"],
      ["-mother"],
      ["--config", "model = 'other'"],
      ["-cmodel_reasoning_effort='low'"],
      ["-c", "model_reasoning_effort=high"],
      ["--config=model='other'"],
    ]) {
      expect(launchModelError("codex", {}, args)).toBeUndefined();
      expect(launchModelError("codex", { effort: "high" }, args)).toContain("arguments");
    }
    expect(
      launchModelError("codex", { model: "example" }, ["--config", "features.example=true"])
    ).toBeUndefined();
    expect(launchModelError("claude-code", { model: "opus" }, ["--effort=high"])).toContain(
      "arguments"
    );
  });
});

test("shows a reported model only when it is not the choice at launch", () => {
  const report = (launch: object, model: string, effort?: string) =>
    reportedModel({ metadata: { launch }, observed: { model, effort, at: "" } });
  const reply = { model: "claude-opus-5-6", effort: "high" };
  expect(report({ model: "opus[1m]" }, "claude-opus-5-6", "high")).toBeUndefined();
  expect(report({ model: "sonnet" }, "claude-opus-5-6", "high")).toEqual(reply);
  expect(report({ model: "opus", effort: "max" }, "claude-opus-5-6", "high")).toEqual(reply);
  expect(report({}, "claude-opus-5-6", "high")).toEqual(reply);
  expect(reportedModel({ metadata: { launch: { model: "opus" } } })).toBeUndefined();
});
