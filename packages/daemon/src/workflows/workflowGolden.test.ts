/**
 * Golden File Tests for Workflows
 *
 * Tests parsing and validation of real workflow examples
 */

import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { parseWorkflowFromYaml } from "./workflowParser";
import { validateWorkflow } from "./workflowValidator";

const FIXTURES_DIR = path.join(__dirname, "../../../../test/fixtures/workflows");

const parse = (text: string) => {
  const workflow = parseWorkflowFromYaml(text);
  if (!workflow) throw new Error("Could not parse the workflow");
  return workflow;
};
const load = (name: string) => parse(fs.readFileSync(path.join(FIXTURES_DIR, name), "utf8"));

describe("Golden Workflow Files", () => {
  for (const name of fs
    .readdirSync(path.join(__dirname, "builtin"))
    .filter((name) => name.endsWith(".yaml"))) {
    test(`runs validation on the shipped ${name} example`, () => {
      const source = fs.readFileSync(path.join(__dirname, "builtin", name), "utf8");
      expect(validateWorkflow(parse(source))).toEqual([]);
    });
  }

  test("workflow guide examples parse and pass the same validation as the HTTP route", () => {
    const guide = fs.readFileSync(path.join(__dirname, "WORKFLOW_DSL.md"), "utf8");
    const examples = Array.from(guide.matchAll(/```yaml\n([\s\S]*?)\n```/g));
    expect(examples.length).toBeGreaterThan(1);
    for (const [, yaml] of examples) {
      expect(validateWorkflow(parse(yaml ?? ""))).toEqual([]);
    }
  });

  test("should parse and validate sequential-review.yaml", () => {
    const workflow = load("sequential-review.yaml");
    expect(workflow.name).toBe("Sequential Code Review");
    expect(workflow.description).toBe("Developer → Reviewer → Fixer workflow");
    expect(workflow.steps).toHaveLength(3);

    expect(workflow.steps[0].name).toBe("developer");
    expect(workflow.steps[1].name).toBe("reviewer");
    expect(workflow.steps[2].name).toBe("fixer");

    const errors = validateWorkflow(workflow);
    expect(errors).toHaveLength(0);
  });

  test("should parse and validate parallel-research.yaml", () => {
    const workflow = load("parallel-research.yaml");
    expect(workflow.name).toBe("Parallel Research");
    expect(workflow.steps).toHaveLength(2);

    const parallelStep = workflow.steps[0];
    expect(parallelStep.type).toBe("parallel");

    if (parallelStep.type === "parallel") {
      expect(parallelStep.steps.map(({ name }) => name)).toEqual([
        "research-docs",
        "research-code",
        "research-community",
      ]);
      expect(parallelStep.waitFor).toBe("all");
    }

    const errors = validateWorkflow(workflow);
    expect(errors).toHaveLength(0);
  });

  test("should parse and validate conditional-test-fix.yaml", () => {
    const workflow = load("conditional-test-fix.yaml");
    expect(workflow.name).toBe("Test and Fix");
    expect(workflow.steps).toHaveLength(2);

    const conditionalStep = workflow.steps[1];
    expect(conditionalStep.type).toBe("if");

    if (conditionalStep.type === "if") {
      expect(conditionalStep.condition).toBe("${steps.run-tests.test_status} == '0'");
      expect(conditionalStep.then).toHaveLength(2);
      expect(conditionalStep.else).toMatchObject([{ name: "success", type: "log" }]);
      expect(conditionalStep.else).toHaveLength(1);
    }

    const errors = validateWorkflow(workflow);
    expect(errors).toHaveLength(0);
  });

  test("should parse and validate foreach-files.yaml", () => {
    const workflow = load("foreach-files.yaml");
    expect(workflow.name).toBe("Process Files");
    expect(workflow.steps).toHaveLength(2);

    const foreachStep = workflow.steps[0];
    expect(foreachStep.type).toBe("foreach");

    if (foreachStep.type === "foreach") {
      expect(foreachStep.items).toBe("${files}");
      expect(foreachStep.step).toMatchObject({ name: "process-file", type: "session" });
    }

    const errors = validateWorkflow(workflow);
    expect(errors).toHaveLength(0);
  });

  test("should parse and validate retry-strategy.yaml", () => {
    const workflow = load("retry-strategy.yaml");
    expect(workflow.name).toBe("Retry Strategy");
    expect(workflow.steps).toHaveLength(2);

    const retryStep = workflow.steps[0];
    expect(retryStep.type).toBe("session");

    if (retryStep.type === "session") {
      expect(retryStep.onError).toBe("retry");
      expect(retryStep.retry).toBeDefined();
      expect(retryStep.retry?.maxAttempts).toBe(3);
      expect(retryStep.retry?.delay).toBe(1000);
    }

    const errors = validateWorkflow(workflow);
    expect(errors).toHaveLength(0);
  });

  test("should parse but fail validation for invalid-missing-cwd.yaml", () => {
    const workflow = load("invalid-missing-cwd.yaml");
    expect(workflow.name).toBe("Invalid Workflow - Missing CWD");

    const errors = validateWorkflow(workflow);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.message.includes("cwd"))).toBe(true);
  });

  test("should handle all step types in complex workflow", () => {
    const workflow = parse(`
name: "Complex Workflow"
description: "Contains all step types"

steps:
  - name: session-step
    type: session
    provider: claude-code
    cwd: /tmp
    prompt: "Test"

  - name: parallel-step
    type: parallel
    waitFor: all
    steps:
      - name: task1
        type: log
        message: "Task 1"
      - name: task2
        type: log
        message: "Task 2"

  - name: conditional-step
    type: if
    condition: "\${test} == 'true'"
    then:
      - name: success
        type: log
        message: "Success"
    else:
      - name: fallback
        type: session
        provider: claude-code
        cwd: /tmp
        onError: retry
        retry: { maxAttempts: 3, delay: 1000 }

  - name: loop-step
    type: foreach
    items: "\${items}"
    step:
      name: process
      type: log
      message: "Processing \${item}"

  - name: log-step
    type: log
    message: "All done"
`);
    expect(workflow.steps).toHaveLength(5);

    expect(workflow.steps[0].type).toBe("session");
    expect(workflow.steps[1].type).toBe("parallel");
    expect(workflow.steps[2].type).toBe("if");
    expect(workflow.steps[3].type).toBe("foreach");
    expect(workflow.steps[4].type).toBe("log");

    const errors = validateWorkflow(workflow);
    expect(errors).toHaveLength(0);
  });

  test("rejects unsupported extraction before launching the provider", () => {
    const workflow = parse(`
name: "Extract Test"
steps:
  - name: extract-step
    type: session
    provider: claude-code
    cwd: /tmp
    extract:
      regex_result:
        type: regex
        pattern: "Result: (.*)"
      json_result:
        type: jsonpath
        path: "$.data.value"
      xml_result:
        type: xpath
        path: "//result/text()"
`);
    const step = workflow.steps[0];
    expect(step.type).toBe("session");

    if (step.type === "session") {
      expect(step.extract).toBeDefined();
      expect(step.extract?.regex_result.type).toBe("regex");
      expect(step.extract?.json_result.type).toBe("jsonpath");
    }
    expect(validateWorkflow(workflow)).toMatchObject([
      {
        path: "steps.extract-step.extract.xml_result.type",
        message: expect.stringContaining("xpath"),
      },
    ]);
  });

  test("should validate wait conditions", () => {
    const workflow = parse(`
name: "Wait Conditions Test"
steps:
  - name: wait-step
    type: session
    provider: claude-code
    cwd: /tmp
    wait:
      - type: idle_prompt
        timeout: 5000
      - type: permission_prompt
      - type: stop
      - type: event
        eventType: "custom-event"
      - type: timeout
        timeout: 10000
`);
    const step = workflow.steps[0];
    expect(step.type).toBe("session");

    if (step.type === "session") {
      expect(step.wait).toHaveLength(5);
      expect(step.wait?.[0].type).toBe("idle_prompt");
      expect(step.wait?.[3].type).toBe("event");
      expect(step.wait?.[3].eventType).toBe("custom-event");
    }

    const errors = validateWorkflow(workflow);
    expect(errors).toHaveLength(0);
  });
});
