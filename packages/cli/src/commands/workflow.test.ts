import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import {
  cancelWorkflow,
  createWorkflow,
  getWorkflowStatus,
  parseWorkflowCreateOptions,
  parseWorkflowLogsOptions,
  parseWorkflowRunOptions,
  parseWorkflowShowOptions,
  parseWorkflowStatusOptions,
  runWorkflow,
  showWorkflowLogs,
} from "./workflow";

const socket = "/tmp/codepiper.sock";

describe("Workflow CLI Options Parsing", () => {
  describe("parseWorkflowCreateOptions", () => {
    test("parses valid create command", () => {
      expect(parseWorkflowCreateOptions(["workflow.yaml"]).file).toBe("workflow.yaml");
      expect(parseWorkflowCreateOptions(["workflow.json"]).file).toBe("workflow.json");
    });

    test("throws error if file is missing", () => {
      expect(() => parseWorkflowCreateOptions([])).toThrow("file path is required");
    });

    test("parses workflow ID from args", () => {
      expect(parseWorkflowCreateOptions(["workflow.yaml", "--id", "custom-wf-id"])).toMatchObject({
        file: "workflow.yaml",
        id: "custom-wf-id",
      });
    });
  });

  describe("parseWorkflowShowOptions", () => {
    test("parses valid show command", () => {
      expect(parseWorkflowShowOptions(["wf-123"]).workflowId).toBe("wf-123");
    });

    test("throws error if workflow ID is missing", () => {
      expect(() => parseWorkflowShowOptions([])).toThrow("workflow ID is required");
    });
  });

  describe("parseWorkflowRunOptions", () => {
    test("parses valid run command", () => {
      const options = parseWorkflowRunOptions(["wf-123"]);
      expect(options.workflowId).toBe("wf-123");
      expect(options.variables).toEqual({});
    });

    test("parses run command with variables", () => {
      const args = ["wf-123", "--var", "CWD=/test", "--var", "FEATURE=login"];
      const options = parseWorkflowRunOptions(args);
      expect(options.workflowId).toBe("wf-123");
      expect(options.variables).toEqual({ CWD: "/test", FEATURE: "login" });
    });

    test("parses run command with -v flag", () => {
      expect(parseWorkflowRunOptions(["wf-123", "-v", "KEY=VALUE"]).variables).toEqual({
        KEY: "VALUE",
      });
    });

    test("throws error if workflow ID is missing", () => {
      expect(() => parseWorkflowRunOptions([])).toThrow("workflow ID is required");
    });

    test("throws error if variable is invalid", () => {
      expect(() => parseWorkflowRunOptions(["wf-123", "--var", "invalid"])).toThrow(
        "Invalid variable format"
      );
    });
  });

  describe("parseWorkflowStatusOptions", () => {
    test("parses valid status command", () => {
      expect(parseWorkflowStatusOptions(["exec-123"]).executionId).toBe("exec-123");
    });

    test("throws error if execution ID is missing", () => {
      expect(() => parseWorkflowStatusOptions([])).toThrow("execution ID is required");
    });
  });

  describe("parseWorkflowLogsOptions", () => {
    test("parses valid logs command", () => {
      expect(parseWorkflowLogsOptions(["exec-123"])).toMatchObject({
        executionId: "exec-123",
        follow: false,
      });
    });

    test("parses logs command with follow flag", () => {
      expect(parseWorkflowLogsOptions(["exec-123", "--follow"])).toMatchObject({
        executionId: "exec-123",
        follow: true,
      });
    });

    test("parses logs command with -f flag", () => {
      expect(parseWorkflowLogsOptions(["exec-123", "-f"]).follow).toBe(true);
    });

    test("throws error if execution ID is missing", () => {
      expect(() => parseWorkflowLogsOptions([])).toThrow("execution ID is required");
    });
  });
});

describe("Workflow Logs Command", () => {
  afterEach(() => {
    delete process.env.CODEPIPER_WORKFLOW_LOG_POLL_MS;
  });

  test("prints execution status and step details", async () => {
    using log = spyOn(console, "log").mockImplementation(() => {});
    using request = spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        execution: { id: "exec-123", status: "running" },
        steps: [
          {
            stepName: "step1",
            status: "running",
            result: { note: "\u009b2J" },
            errorMessage: "\u001b[2Jgone",
          },
        ],
      })
    );

    await showWorkflowLogs({ executionId: "exec-123", follow: false, socket });

    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[0]).toBe("http://localhost/workflows/executions/exec-123");
    const output = log.mock.calls.map((args) => args.join(" ")).join("\n");
    expect(output).toContain("Execution: exec-123");
    expect(output).toContain("Status: running");
    expect(output).toContain("[step1] running");
    // Text of a model must not reach the terminal as a command.
    expect(output).toContain('{"note":"\\u009b2J"}');
    expect(output).toContain("Error: [2Jgone");
  });

  test("runs a workflow by its name", async () => {
    using _log = spyOn(console, "log").mockImplementation(() => {});
    using request = spyOn(globalThis, "fetch").mockImplementation((async (url: string) =>
      Response.json(
        url.endsWith("/workflows")
          ? { workflows: [{ id: "wf-9f2c", name: "Nightly review" }] }
          : { execution: { id: "exec-1", status: "pending" } }
      )) as typeof fetch);

    await runWorkflow({ workflowId: "nightly review", variables: {}, socket });

    expect(request.mock.calls.map(([url]) => url)).toEqual([
      "http://localhost/workflows",
      "http://localhost/workflows/wf-9f2c/execute",
    ]);
  });

  test("follows logs until execution reaches terminal state", async () => {
    process.env.CODEPIPER_WORKFLOW_LOG_POLL_MS = "1";
    using log = spyOn(console, "log").mockImplementation(() => {});
    const reply = (status: string) =>
      Response.json({
        execution: { id: "exec-123", status },
        steps: [{ stepName: "step1", status }],
      });
    using request = spyOn(globalThis, "fetch")
      .mockImplementation((async () => reply("completed")) as typeof fetch)
      .mockResolvedValueOnce(reply("running"));

    await showWorkflowLogs({ executionId: "exec-123", follow: true, socket });

    expect(request.mock.calls.length).toBeGreaterThanOrEqual(2);
    const output = log.mock.calls.map((args) => args.join(" ")).join("\n");
    expect(output).toContain("Following execution updates... Press Ctrl+C to stop.");
    expect(output).toContain("Status: running");
    expect(output).toContain("Status: completed");
  });
});

describe("Workflow Status/Cancel Commands", () => {
  test("status uses execution-centric endpoint", async () => {
    using _log = spyOn(console, "log").mockImplementation(() => {});
    using request = spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        execution: {
          id: "exec-123",
          workflowId: "wf-123",
          status: "running",
          startedAt: new Date().toISOString(),
        },
        steps: [],
      })
    );
    await getWorkflowStatus({ executionId: "exec-123", socket });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[0]).toBe("http://localhost/workflows/executions/exec-123");
  });

  test("cancel uses execution-centric endpoint", async () => {
    using _log = spyOn(console, "log").mockImplementation(() => {});
    using request = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ success: true }));
    await cancelWorkflow({ executionId: "exec-123", socket });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[0]).toBe(
      "http://localhost/workflows/executions/exec-123/cancel"
    );
  });
});

describe("Workflow Create Command", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), "codepiper-workflow-test-"));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  test("surfaces workflow validation errors from API with detailed paths", async () => {
    const file = path.join(directory, "invalid.yaml");
    writeFileSync(
      file,
      `name: Invalid Workflow
steps:
  - name: broken-step
    type: session
`
    );
    using _request = spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json(
        {
          error: "Workflow definition validation failed",
          validationErrors: [
            {
              path: "steps.broken-step.cwd",
              line: 3,
              message: "Session step requires 'cwd' field",
            },
          ],
        },
        { status: 422 }
      )
    );

    const failed = await createWorkflow({ file, socket }).catch(String);
    expect(failed).toContain("Workflow validation failed");
    expect(failed).toContain("line 3, steps.broken-step.cwd: Session step requires 'cwd' field");
  });

  test("sends the file as it is, and names the ID to repeat after a lost reply", async () => {
    const file = path.join(directory, "notes.yaml");
    const text = "# Keep this comment\nname: Notes\nsteps: []\n";
    writeFileSync(file, text);
    using request = spyOn(globalThis, "fetch").mockRejectedValue(
      Object.assign(new Error("The socket connection was closed"), { code: "ECONNRESET" })
    );

    const failed = await createWorkflow({ file, socket }).catch(String);
    expect(request).toHaveBeenCalledTimes(1);
    const { id, source } = JSON.parse(String(request.mock.calls[0]?.[1]?.body));
    expect(source).toEqual({ text, format: "yaml" });
    expect(failed).toContain(`--id ${id}`);
  });
});
