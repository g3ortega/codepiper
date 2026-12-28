import { expect, test } from "bun:test";
import type { PolicyRule } from "@/types/api";
import {
  conditions,
  editPatterns,
  moveRule,
  patternList,
  rulePreview,
  toggleTool,
} from "./ruleDraft";

const base: PolicyRule = { id: "files", action: "ask" };
const scoped = {
  ...base,
  tool: ["Read", "Glob", "!ReadTemp"],
  cwd: ["/project/notes", "/project/examples"],
  session: "demo-*",
  args: { file_path: ["*.md", "*.txt"], format: "plain" },
  reason: "Check with the author",
} satisfies PolicyRule;

test("tool shortcuts combine names without turning custom globs into comma-separated text", () => {
  expect(toggleTool("", "Read")).toBe("Read");
  expect(toggleTool("Read", "Read")).toBe("");
  expect(toggleTool("Read", "Glob")).toEqual(["Read", "Glob"]);
  expect(toggleTool(["", "Read", "!Edit"], "Glob")).toEqual(["", "Read", "!Edit", "Glob"]);
  expect(toggleTool(["{Read,Open}", "!ReadTemp"], "Read")).toEqual([
    "{Read,Open}",
    "!ReadTemp",
    "Read",
  ]);
  expect(toggleTool(scoped.tool, "Read")).toEqual(["Glob", "!ReadTemp"]);
  expect(scoped.tool).toEqual(["Read", "Glob", "!ReadTemp"]);
});

test("lines separate patterns while preserving an imported array and literal commas", () => {
  expect(editPatterns("", "{Read,Glob}")).toBe("{Read,Glob}");
  expect(editPatterns("Read", "Read\n{Glob,Grep}")).toEqual(["Read", "{Glob,Grep}"]);
  expect(editPatterns(["Glob"], "{Read,Glob}")).toEqual(["{Read,Glob}"]);
  expect(editPatterns(scoped.tool, patternList(scoped.tool).join("\n"))).toEqual(scoped.tool);
});

test("a blank draft and exclusions alone differ from an omitted filter", () => {
  expect(rulePreview({ ...base, tool: "" })).toBe(
    "No named tools match yet. Choose a tool or enter a pattern."
  );
  expect(rulePreview({ ...base, tool: [] })).toBe(
    "No named tools match yet. Choose a tool or enter a pattern."
  );
  expect(rulePreview({ ...base, tool: "!Read" })).toContain("Exclusions alone match no tools.");
  expect(rulePreview(base)).toBe("Require approval for any tool.");
  expect(rulePreview({ ...base, tool: ["*", "!Edit"], action: "deny" })).toBe(
    "Deny any tool, excluding “Edit”."
  );
});

test("the preview keeps exclusions distinct and lists every existing condition", () => {
  expect(rulePreview(scoped)).toBe(
    "Require approval for tools matching “Read” or “Glob”, excluding “ReadTemp” when all other conditions match."
  );
  expect(conditions(scoped)).toEqual([
    ["Working directory", ["/project/notes", "/project/examples"]],
    ["Session ID", ["demo-*"]],
    ["Argument “file_path”", ["*.md", "*.txt"]],
    ["Argument “format”", ["plain"]],
  ]);
});

test("reordering moves the whole rule without mutating the original or losing precedence", () => {
  const all: PolicyRule = { id: "other", action: "deny", tool: "*" };
  const rules = [base, scoped, all];
  const moved = moveRule(rules, 2, 0);
  expect(moved).toEqual([all, base, scoped]);
  expect(moved[2]).toBe(scoped);
  expect(moveRule(moved, 0, 2)).toEqual(rules);
  expect(moveRule(rules, 0, -1)).toBe(rules);
  expect(moveRule(rules, 2, 3)).toBe(rules);
  expect(rules).toEqual([base, scoped, all]);
});
