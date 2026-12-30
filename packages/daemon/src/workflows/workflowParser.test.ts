/**
 * Workflow Parser Tests
 *
 * Tests for parsing YAML/JSON workflow definitions.
 * workflowGolden.test.ts proves the other kinds of steps.
 */

import { describe, expect, test } from "bun:test";
import { parseWorkflow } from "./workflowParser";
import type { WorkflowDefinition } from "./workflowTypes";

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
    const source = {
      name: "Simple Workflow",
      steps: [{ name: "step1", type: "session", provider: "claude-code", cwd: "/tmp" }],
    };

    expect(parseWorkflow(JSON.stringify(source))).toEqual(source as WorkflowDefinition);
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
});
