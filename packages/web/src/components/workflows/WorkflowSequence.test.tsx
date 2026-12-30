import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { WorkflowExecution, WorkflowExecutionStep } from "@/types/api";
import { isActiveRun, RunTimeline, WorkflowSequence } from "./WorkflowSequence";

const execution: WorkflowExecution = {
  id: "run-1",
  workflowId: "review",
  startedAt: "2026-01-15T00:00:00Z",
  completedAt: "2026-01-15T00:00:02Z",
  status: "completed",
  context: { private: "run input" },
};

function timeline(steps: WorkflowExecutionStep[], run = execution) {
  return renderToStaticMarkup(
    <MemoryRouter>
      <RunTimeline execution={run} steps={steps} />
    </MemoryRouter>
  );
}

describe("workflow run history", () => {
  test("renders repeated attempts and loop iterations in recorded order without exposing results", () => {
    const common = { executionId: execution.id, stepName: "review" };
    const html = timeline([
      { ...common, id: 1, status: "failed", errorMessage: "First attempt failed" },
      {
        ...common,
        id: 2,
        status: "completed",
        sessionId: "session-2",
        result: { text: "step output" },
      },
      { ...common, id: 3, stepName: "report[0]", status: "skipped" },
    ]);
    expect(html.match(/>review</g)).toHaveLength(2);
    expect(html.indexOf("First attempt failed")).toBeLessThan(html.indexOf("/sessions/session-2"));
    expect(html.indexOf("/sessions/session-2")).toBeLessThan(html.indexOf("report[0]"));
    expect(html).toContain("skipped");
    expect(html).not.toContain("step output");
    expect(html).not.toContain("run input");
    expect(html).not.toContain("Invalid Date");
  });

  test("distinguishes pending work, empty history and a failed execution", () => {
    expect(timeline([], { ...execution, status: "pending" })).toContain(
      "Waiting for the first step"
    );
    expect(timeline([], { ...execution, status: "cancelled" })).toContain("No steps were recorded");
    expect(timeline([], { ...execution, status: "failed", errorMessage: "Run failed" })).toContain(
      "Run failed"
    );
    expect(isActiveRun("pending")).toBe(true);
    expect(isActiveRun("running")).toBe(true);
    expect(isActiveRun("completed")).toBe(false);
    expect(isActiveRun("failed")).toBe(false);
    expect(isActiveRun("cancelled")).toBe(false);
  });

  test("handles unavailable saved steps without breaking the rest of the page", () => {
    expect(renderToStaticMarkup(<WorkflowSequence definition={{ steps: [null] }} />)).toContain(
      "unavailable"
    );
  });
});
