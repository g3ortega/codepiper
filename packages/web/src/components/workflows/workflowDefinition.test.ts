import { describe, expect, test } from "bun:test";
import {
  convertDefinition,
  formatDefinition,
  isWorkflowId,
  parseDefinition,
  parseVariables,
  workflowError,
  workflowPlan,
} from "./workflowDefinition";

const yaml = `name: Review changes
description: Check a patch
steps:
  - name: checks
    type: parallel
    wait_for: any
    steps:
      - name: read
        type: session
        provider: claude-code
        cwd: \${CWD}
        prompt: Check the patch
      - name: choose
        type: if
        condition: \${ready}
        then:
          - name: files
            type: foreach
            items: \${files}
            step:
              name: report
              type: log
              message: \${item}
        else:
          - name: pause
            type: log
            message: Waiting
`;

describe("workflow editor", () => {
  test("round trips the workflow between YAML and JSON while preserving values", () => {
    const source = parseDefinition(yaml, "yaml");
    const json = formatDefinition(source, "json");
    const converted = parseDefinition(json, "json");
    expect(converted).toEqual(source);
    expect(parseDefinition(formatDefinition(converted, "yaml"), "yaml")).toEqual(source);
    expect(JSON.stringify(source)).toContain("${CWD}");
    // The daemon reads these words as values, so text that looks like one needs its quotes.
    const words = { yes: "True", none: "~", hex: "0x10", real: true };
    expect(parseDefinition(formatDefinition(words, "yaml"), "yaml")).toEqual(words);
  });

  test("restores exact YAML after an unedited conversion, including comments", () => {
    const original = { format: "yaml" as const, text: `# Before release\n${yaml}` };
    const json = convertDefinition(original);
    expect(json.text).not.toContain("# Before release");
    expect(convertDefinition(json)).toEqual(original);
    const changed = { ...json, text: json.text.replace("Review changes", "Review today") };
    const revised = convertDefinition(changed);
    expect(revised.text).toContain("Review today");
    expect(convertDefinition(revised).text).toEqual(changed.text);
  });

  test("refuses IDs that no route can open", () => {
    expect(isWorkflowId("starter_1-b")).toBe(true);
    for (const id of ["", "a/b", "work flow", "test?", "a.b", "executions"])
      expect(isWorkflowId(id)).toBe(false);
  });

  test("names the line of a syntax error, and stops lists, loops and huge aliases", () => {
    expect(() => parseDefinition("name: Check\nsteps: [", "yaml")).toThrow("line 2");
    expect(() => parseDefinition("not json", "json")).toThrow("JSON syntax");
    expect(() => parseDefinition('{"value":1e999}', "json")).toThrow("finite");
    expect(parseDefinition("a: &x [1]\nb: *x", "yaml")).toEqual({ a: [1], b: [1] });
    const bomb = `a: &a [${"x,".repeat(999)}]\nb: [${"*a,".repeat(999)}]`;
    expect(() => parseDefinition(bomb, "yaml")).toThrow("too large");
    for (const text of ["[]", "steps: &loop [*loop]", "name: demo\nname: duplicate"])
      expect(() => parseDefinition(text, "yaml")).toThrow();
    expect(() => workflowPlan([{ name: "x", type: "typo" }])).toThrow("unknown type");
    for (const steps of [undefined, [null], [{ type: "log" }]])
      expect(() => workflowPlan(steps)).toThrow();
  });

  test("formats daemon validation paths and duplicate conflicts without logging the body", () => {
    const error = {
      status: 422,
      response: {
        validationErrors: [
          { path: "steps.review.cwd", message: "Missing working directory" },
          { path: "steps", line: 7, message: "Duplicate step name" },
        ],
      },
    };
    expect(workflowError(error, "Save failed")).toBe(
      "steps.review.cwd — Missing working directory\nLine 7 — Duplicate step name"
    );
    expect(workflowError({ status: 409 }, "Save failed")).toContain("already in use");
    expect(workflowError({ status: 500, response: { error: "internal" } }, "Save failed")).toBe(
      "Save failed"
    );
  });

  test("allows optional run variables and rejects non-object input", () => {
    expect(parseVariables(" ")).toEqual({});
    expect(parseVariables('{"files":["a","b"],"ready":false}')).toEqual({
      files: ["a", "b"],
      ready: false,
    });
    for (const text of ["[1]", "null", '"a"', "{"]) {
      expect(() => parseVariables(text)).toThrow();
    }
    expect(() => parseVariables('{"limits":[1e999]}')).toThrow("finite");
  });
});

describe("workflow sequence", () => {
  test("follows nested parallel, conditional and loop branches without exposing their inputs", () => {
    const steps = workflowPlan(parseDefinition(yaml, "yaml").steps);
    expect(steps[0].kind).toBe("Parallel · wait for one");
    const [read, choose] = steps[0].branches[0].steps;
    expect(read.kind).toBe("Session · claude-code");
    expect(choose.branches.map(({ label }) => label)).toEqual(["Then", "Else"]);
    expect(choose.branches[0].steps[0].branches[0].steps[0].name).toBe("report");
    expect(choose.branches[1].steps[0].name).toBe("pause");
    expect(JSON.stringify(steps)).not.toContain("Check the patch");
    expect(JSON.stringify(steps)).not.toContain("${CWD}");
  });
});

test("shows the model in the plan and flags unsupported settings before save", () => {
  const step = {
    name: "check",
    type: "session",
    provider: "claude-code",
    model: "sonnet",
    effort: "high",
  };
  expect(workflowPlan([step])[0]?.kind).toBe("Session · claude-code · sonnet · high effort");
  expect(() => workflowPlan([{ ...step, effort: "no" }])).toThrow("effort");
  expect(() => workflowPlan([{ ...step, model: 42 }])).toThrow("model ID");
  expect(() => workflowPlan([{ ...step, args: ["--model=opus"] }])).toThrow("overrides");
  expect(() =>
    workflowPlan([{ ...step, extract: { xml: { type: "xpath", path: "/*" } } }])
  ).toThrow("regex or jsonpath");
});
