import { describe, expect, test } from "bun:test";
import { isModelId, launchModelArgs, launchModelError } from "./launchModel";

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
