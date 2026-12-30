/**
 * Workflow Validator Tests
 *
 * Tests for validating workflow structure, dependencies, and configurations.
 * workflowGolden.test.ts proves which forms of each step are accepted.
 */

import { describe, expect, test } from "bun:test";
import type { WorkflowDefinition, WorkflowStep } from "./workflowTypes";
import { validateWorkflow } from "./workflowValidator";

describe("validateWorkflow", () => {
  const session = { name: "step1", type: "session", provider: "claude-code", cwd: "/tmp" };
  const log = { name: "log1", type: "log", message: "Hello" };
  const messages = (...steps: object[]) =>
    validateWorkflow({ name: "Workflow", steps } as WorkflowDefinition).map((e) => e.message);

  test("should validate simple workflow", () => {
    expect(messages(session)).toHaveLength(0);
  });

  test.each([
    ["an empty list of steps", [], "at least one step"],
    ["duplicate step names", [session, { ...log, name: "step1" }], "Duplicate step name: step1"],
    ["a session without cwd", [{ ...session, cwd: undefined }], "cwd"],
    [
      "a wait for hooks with Codex",
      [{ ...session, provider: "codex", wait: [{ type: "idle_prompt" }] }],
      "requires native hooks",
    ],
    [
      "extraction with Codex",
      [
        {
          ...session,
          provider: "codex",
          extract: { result: { type: "regex", pattern: "Result: (.*)" } },
        },
      ],
      "requires transcript tailing",
    ],
    ["an event wait without eventType", [{ ...session, wait: [{ type: "event" }] }], "eventType"],
    [
      "regex extraction without pattern",
      [{ ...session, extract: { result: { type: "regex" } } }],
      "pattern",
    ],
    [
      "jsonpath extraction without path",
      [{ ...session, extract: { result: { type: "jsonpath" } } }],
      "path",
    ],
    ["onError retry without retry settings", [{ ...session, onError: "retry" }], "retry"],
    [
      "an if without condition",
      [{ name: "check", type: "if", condition: "", then: [log] }],
      "condition",
    ],
    [
      "an if without then steps",
      [{ name: "check", type: "if", condition: "${test}", then: [] }],
      "then",
    ],
    [
      "a parallel without steps",
      [{ name: "tasks", type: "parallel", waitFor: "all", steps: [] }],
      "at least one",
    ],
    ["a foreach without items", [{ name: "loop", type: "foreach", items: "", step: log }], "items"],
    ["a log without message", [{ ...log, message: "" }], "message"],
    [
      "an invalid step inside an if",
      [
        {
          name: "check",
          type: "if",
          condition: "${test}",
          then: [{ ...session, provider: "invalid" }],
        },
      ],
      "provider",
    ],
    [
      "an invalid step inside a parallel",
      [
        {
          name: "tasks",
          type: "parallel",
          waitFor: "all",
          steps: [{ ...session, cwd: undefined }],
        },
      ],
      "cwd",
    ],
  ])("should reject %s", (_title, steps, message) => {
    expect(messages(...steps)[0]).toContain(message);
  });

  test("should reject an unknown provider and not offer an interactive one", () => {
    const [message] = messages({ ...session, provider: "invalid-provider" });
    expect(message).toContain("provider");
    expect(message).not.toContain("opencode");
  });

  test("a repeated name comes before the errors that would point to the wrong step", () => {
    const steps = [
      { name: "greet", type: "log" },
      { name: "greet", type: "log", message: "Hello" },
    ] as WorkflowDefinition["steps"];
    expect(validateWorkflow({ name: "Greetings", steps })).toEqual([
      { message: "Duplicate step name: greet", path: "steps", stepName: "greet" },
    ]);
  });

  test("should allow codex provider with timeout-only wait condition", () => {
    const workflow: WorkflowDefinition = {
      name: "Codex Timeout Wait",
      steps: [
        {
          name: "step1",
          type: "session",
          provider: "codex",
          cwd: "/tmp",
          wait: [{ type: "timeout", timeout: 1000 }],
        },
      ],
    };

    const errors = validateWorkflow(workflow);
    expect(errors).toHaveLength(0);
  });

  test("rejects OpenCode workflow steps even without a hook-based wait", () => {
    const errors = validateWorkflow({
      name: "Interactive terminals",
      steps: [{ name: "open", type: "session", provider: "opencode", cwd: "/tmp" }],
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe("steps.open.provider");
    expect(errors[0].message).toContain("interactive");
  });

  test("checks session model, effort and extraction before starting", () => {
    const step = {
      type: "session",
      name: "review",
      provider: "claude-code",
      cwd: "/tmp",
      model: "sonnet",
      effort: "high",
    } as const;
    const validate = (override: object) =>
      validateWorkflow({ name: "review", steps: [{ ...step, ...override }] })
        .map((e) => e.message)
        .join(" ");
    expect(validate({})).toBe("");
    expect(validate({ model: "bad model" })).toContain("model ID");
    expect(validate({ effort: "unsupported" })).toContain("effort");
    expect(validate({ args: ["--model", "opus"] })).toContain("overrides");
    expect(validate({ args: 12 })).toContain("arguments");
    expect(validate({ extract: { last: { type: "regex", pattern: "[" } } })).toContain(
      "regular expression"
    );
    expect(validate({ wait: [{ type: "timeout" }] })).toContain("duration");
    expect(validate({ wait: [{ type: "stop", timeout: "soon" }] })).toContain("timeout");
  });

  test("refuses a result of a step that has not run yet, and nothing else", () => {
    const log = (name: string, message: string): WorkflowStep => ({ name, type: "log", message });
    const workflow: WorkflowDefinition = {
      name: "References",
      steps: [
        log("first", "${steps.last.status}"),
        {
          name: "both",
          type: "parallel",
          waitFor: "all",
          steps: [log("a", "${steps.first.status}"), log("b", "${steps.a.status}")],
        },
        {
          name: "maybe",
          type: "if",
          condition: "${steps.b.status}",
          then: [log("yes", "${steps.a.status}")],
          else: [log("no", "${steps.yes.status}")],
        },
        {
          name: "each",
          type: "foreach",
          items: "${steps.yes.list}",
          step: log("one", "${steps.one[0].status} ${steps.no.status}"),
        },
        log("last", "${steps.one[1].status} ${steps.typo.status} \\${steps.last.status}"),
      ],
    };

    expect(validateWorkflow(workflow)).toEqual([
      {
        message: "Step first uses the result of last, which has not run yet.",
        path: "steps.first",
        stepName: "first",
      },
      {
        message: "Step b uses the result of a, which has not run yet.",
        path: "steps.both.steps[1]",
        stepName: "b",
      },
      {
        message: "Step no uses the result of yes, which has not run yet.",
        path: "steps.maybe.else[0]",
        stepName: "no",
      },
    ]);
  });
});
