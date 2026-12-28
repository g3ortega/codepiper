import { describe, expect, test } from "bun:test";
import type { Workflow } from "@/types/api";
import {
  formatDefinition,
  parseDefinition,
  parseVariables,
  starterDefinition,
  workflowError,
  workflowPayload,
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

const original: Workflow = {
  id: "review",
  name: "Review changes",
  definition: starterDefinition,
  createdAt: "2026-01-15T00:00:00Z",
  updatedAt: "2026-01-15T00:00:00Z",
};

describe("workflow editor", () => {
  test("creates the daemon payload and leaves the source workflow intact", () => {
    const copy = workflowPayload("review-v2", yaml, "yaml", [original]);
    expect(copy.id).toBe("review-v2");
    expect(copy.name).toBe("Review changes");
    expect(copy.description).toBe("Check a patch");
    expect(copy.definition.name).toBe(copy.name);
    expect(copy.definition.steps).toHaveLength(1);
    expect(original.definition).toBe(starterDefinition);
    expect(JSON.stringify(copy.definition)).toContain("${CWD}");
    expect(JSON.stringify(copy.definition)).toContain("${item}");
  });

  test("round trips the workflow between YAML and JSON while preserving values", () => {
    const source = parseDefinition(yaml, "yaml");
    const json = formatDefinition(source, "json");
    const converted = parseDefinition(json, "json");
    expect(converted).toEqual(source);
    expect(parseDefinition(formatDefinition(converted, "yaml"), "yaml")).toEqual(source);
    expect(
      workflowPayload("starter_1", formatDefinition(starterDefinition, "yaml"), "yaml", [])
        .definition
    ).toEqual(starterDefinition);
  });

  test("rejects duplicate, empty and unroutable IDs before posting", () => {
    expect(() => workflowPayload("review", yaml, "yaml", [original])).toThrow("already in use");
    for (const id of ["", "a/b", "work flow", "test?", "a.b", "executions"]) {
      expect(() => workflowPayload(id, yaml, "yaml", [])).toThrow("workflow ID");
    }
  });

  test("stops invalid definitions, syntax errors and recursive aliases", () => {
    for (const input of [
      "[]",
      "name: demo",
      "name: sample\nsteps: []",
      "name: demo\nsteps: [null]",
      "name: demo\nsteps: [{type: log}]",
      "name: demo\nsteps: &loop [*loop]",
      "name: demo\nname: duplicate",
      "name: demo\nsteps: [",
    ]) {
      expect(() => workflowPayload("create", input, "yaml", [])).toThrow();
    }
    expect(() => parseDefinition("not json", "json")).toThrow("JSON syntax");
    expect(() => parseDefinition('{"value":1e999}', "json")).toThrow("finite");
  });

  test("formats daemon validation paths and duplicate conflicts without logging the body", () => {
    const error = {
      status: 422,
      response: {
        validationErrors: [
          { path: "steps.review.cwd", message: "Missing working directory" },
          { message: "Duplicate step name" },
        ],
      },
    };
    expect(workflowError(error, "Save failed")).toBe(
      "steps.review.cwd — Missing working directory\nDuplicate step name"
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
