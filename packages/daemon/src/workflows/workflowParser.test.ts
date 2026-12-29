/**
 * Workflow Parser Tests
 *
 * Tests for parsing YAML/JSON workflow definitions
 */

import { describe, expect, test } from "bun:test";
import { parseWorkflow, parseWorkflowFromYaml } from "./workflowParser";

describe("parseWorkflow", () => {
  test("should parse valid JSON workflow", () => {
    const json = JSON.stringify({
      name: "Test Workflow",
      description: "A test workflow",
      steps: [
        {
          name: "step1",
          type: "session",
          provider: "claude-code",
          cwd: "/tmp",
          prompt: "Hello",
        },
      ],
    });

    const workflow = parseWorkflow(json);

    expect(workflow).not.toBeNull();
    expect(workflow?.name).toBe("Test Workflow");
    expect(workflow?.description).toBe("A test workflow");
    expect(workflow?.steps).toHaveLength(1);
    expect(workflow?.steps[0].name).toBe("step1");
    expect(workflow?.steps[0].type).toBe("session");
  });

  test("should parse workflow without description", () => {
    const json = JSON.stringify({
      name: "Simple Workflow",
      steps: [
        {
          name: "step1",
          type: "session",
          provider: "claude-code",
          cwd: "/tmp",
        },
      ],
    });

    const workflow = parseWorkflow(json);

    expect(workflow).not.toBeNull();
    expect(workflow?.name).toBe("Simple Workflow");
    expect(workflow?.description).toBeUndefined();
  });

  test("should parse session step with all fields", () => {
    const json = JSON.stringify({
      name: "Full Session",
      steps: [
        {
          name: "session1",
          type: "session",
          provider: "claude-code",
          cwd: "/tmp",
          args: ["--verbose"],
          env: { KEY: "value" },
          prompt: "Do something",
          wait: [{ type: "idle_prompt", timeout: 5000 }, { type: "stop" }],
          extract: {
            result: {
              type: "regex",
              pattern: "Result: (.*)",
            },
          },
          onError: "retry",
          retry: {
            maxAttempts: 3,
            delay: 1000,
          },
        },
      ],
    });

    const workflow = parseWorkflow(json);

    expect(workflow).not.toBeNull();
    const step = workflow?.steps[0];
    expect(step?.type).toBe("session");

    if (step?.type === "session") {
      expect(step.provider).toBe("claude-code");
      expect(step.cwd).toBe("/tmp");
      expect(step.args).toEqual(["--verbose"]);
      expect(step.env).toEqual({ KEY: "value" });
      expect(step.prompt).toBe("Do something");
      expect(step.wait).toHaveLength(2);
      expect(step.wait?.[0].type).toBe("idle_prompt");
      expect(step.wait?.[0].timeout).toBe(5000);
      expect(step.extract?.result.type).toBe("regex");
      expect(step.extract?.result.pattern).toBe("Result: (.*)");
      expect(step.onError).toBe("retry");
      expect(step.retry?.maxAttempts).toBe(3);
    }
  });

  test("should parse conditional step", () => {
    const json = JSON.stringify({
      name: "Conditional Workflow",
      steps: [
        {
          name: "check",
          type: "if",
          condition: "${steps.prev.status} == 'success'",
          then: [
            {
              name: "success-step",
              type: "session",
              provider: "claude-code",
              cwd: "/tmp",
            },
          ],
          else: [
            {
              name: "failure-step",
              type: "session",
              provider: "claude-code",
              cwd: "/tmp",
            },
          ],
        },
      ],
    });

    const workflow = parseWorkflow(json);

    expect(workflow).not.toBeNull();
    const step = workflow?.steps[0];
    expect(step?.type).toBe("if");

    if (step?.type === "if") {
      expect(step.condition).toBe("${steps.prev.status} == 'success'");
      expect(step.then).toHaveLength(1);
      expect(step.else).toHaveLength(1);
      expect(step.then[0].name).toBe("success-step");
      expect(step.else?.[0].name).toBe("failure-step");
    }
  });

  test("should parse parallel step", () => {
    const json = JSON.stringify({
      name: "Parallel Workflow",
      steps: [
        {
          name: "parallel-tasks",
          type: "parallel",
          waitFor: "all",
          steps: [
            {
              name: "task1",
              type: "session",
              provider: "claude-code",
              cwd: "/tmp",
            },
            {
              name: "task2",
              type: "session",
              provider: "claude-code",
              cwd: "/tmp",
            },
          ],
        },
      ],
    });

    const workflow = parseWorkflow(json);

    expect(workflow).not.toBeNull();
    const step = workflow?.steps[0];
    expect(step?.type).toBe("parallel");

    if (step?.type === "parallel") {
      expect(step.waitFor).toBe("all");
      expect(step.steps).toHaveLength(2);
      expect(step.steps[0].name).toBe("task1");
      expect(step.steps[1].name).toBe("task2");
    }
  });

  test("should parse foreach step", () => {
    const json = JSON.stringify({
      name: "Loop Workflow",
      steps: [
        {
          name: "process-files",
          type: "foreach",
          items: "${files}",
          step: {
            name: "process-file",
            type: "session",
            provider: "claude-code",
            cwd: "/tmp",
            prompt: "Process ${item}",
          },
        },
      ],
    });

    const workflow = parseWorkflow(json);

    expect(workflow).not.toBeNull();
    const step = workflow?.steps[0];
    expect(step?.type).toBe("foreach");

    if (step?.type === "foreach") {
      expect(step.items).toBe("${files}");
      expect(step.step.name).toBe("process-file");
      expect(step.step.type).toBe("session");
    }
  });

  test("should parse log step", () => {
    const json = JSON.stringify({
      name: "Log Workflow",
      steps: [
        {
          name: "log1",
          type: "log",
          message: "Processing complete",
        },
      ],
    });

    const workflow = parseWorkflow(json);

    expect(workflow).not.toBeNull();
    const step = workflow?.steps[0];
    expect(step?.type).toBe("log");

    if (step?.type === "log") {
      expect(step.message).toBe("Processing complete");
    }
  });

  test("should return null for invalid JSON", () => {
    const workflow = parseWorkflow("{ invalid json }");
    expect(workflow).toBeNull();
  });

  test("should return null for missing name", () => {
    const json = JSON.stringify({
      steps: [],
    });

    const workflow = parseWorkflow(json);
    expect(workflow).toBeNull();
  });

  test("should return null for missing steps", () => {
    const json = JSON.stringify({
      name: "Test",
    });

    const workflow = parseWorkflow(json);
    expect(workflow).toBeNull();
  });

  test("should handle multiple steps", () => {
    const json = JSON.stringify({
      name: "Multi-Step",
      steps: [
        {
          name: "step1",
          type: "session",
          provider: "claude-code",
          cwd: "/tmp",
        },
        {
          name: "step2",
          type: "log",
          message: "Done",
        },
        {
          name: "step3",
          type: "session",
          provider: "claude-code",
          cwd: "/tmp",
        },
      ],
    });

    const workflow = parseWorkflow(json);

    expect(workflow).not.toBeNull();
    expect(workflow?.steps).toHaveLength(3);
    expect(workflow?.steps[0].name).toBe("step1");
    expect(workflow?.steps[1].name).toBe("step2");
    expect(workflow?.steps[2].name).toBe("step3");
  });
});

describe("parseWorkflowFromYaml", () => {
  test("should parse valid YAML workflow", () => {
    const yaml = `
name: YAML Workflow
description: Test YAML parsing
steps:
  - name: step1
    type: session
    provider: claude-code
    cwd: /tmp
    prompt: Hello from YAML
`;

    const workflow = parseWorkflowFromYaml(yaml);

    expect(workflow).not.toBeNull();
    expect(workflow?.name).toBe("YAML Workflow");
    expect(workflow?.description).toBe("Test YAML parsing");
    expect(workflow?.steps).toHaveLength(1);
    expect(workflow?.steps[0].name).toBe("step1");
  });

  test("should parse YAML with arrays and objects", () => {
    const yaml = `
name: Complex YAML
steps:
  - name: session1
    type: session
    provider: claude-code
    cwd: /tmp
    args:
      - --verbose
      - --debug
    env:
      KEY1: value1
      KEY2: value2
    wait:
      - type: idle_prompt
        timeout: 5000
      - type: stop
    extract:
      result:
        type: regex
        pattern: "Result: (.*)"
`;

    const workflow = parseWorkflowFromYaml(yaml);

    expect(workflow).not.toBeNull();
    const step = workflow?.steps[0];

    if (step?.type === "session") {
      expect(step.args).toEqual(["--verbose", "--debug"]);
      expect(step.env).toEqual({ KEY1: "value1", KEY2: "value2" });
      expect(step.wait).toHaveLength(2);
      expect(step.extract?.result.type).toBe("regex");
    }
  });

  test("should return null for invalid YAML", () => {
    const yaml = `
name: Invalid
steps:
  - name: broken
    type: session
    bad_indent:
  wrong level
`;

    const workflow = parseWorkflowFromYaml(yaml);
    expect(workflow).toBeNull();
  });

  test("should parse nested conditional steps in YAML", () => {
    const yaml = `
name: Nested YAML
steps:
  - name: check
    type: if
    condition: "\${test} == 'true'"
    then:
      - name: success
        type: log
        message: Success!
    else:
      - name: failure
        type: log
        message: Failed!
`;

    const workflow = parseWorkflowFromYaml(yaml);

    expect(workflow).not.toBeNull();
    const step = workflow?.steps[0];

    if (step?.type === "if") {
      expect(step.then).toHaveLength(1);
      expect(step.else).toHaveLength(1);
    }
  });

  test("should normalize wait_for to waitFor in YAML parallel steps", () => {
    const yaml = `
name: Parallel YAML
steps:
  - name: research
    type: parallel
    wait_for: any
    steps:
      - name: child-1
        type: log
        message: one
      - name: child-2
        type: log
        message: two
`;

    const workflow = parseWorkflowFromYaml(yaml);
    expect(workflow).not.toBeNull();

    const step = workflow?.steps[0];
    expect(step?.type).toBe("parallel");

    if (step?.type === "parallel") {
      expect(step.waitFor).toBe("any");
      expect(step.steps).toHaveLength(2);
    }
  });
});
