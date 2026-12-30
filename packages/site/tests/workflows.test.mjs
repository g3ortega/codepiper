import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { EventBus } from "../../core/src/index.ts";
import { Database } from "../../daemon/src/db/db.ts";
import { createWorkflowDb } from "../../daemon/src/db/workflowDb.ts";
import { parseWorkflowFromYaml } from "../../daemon/src/workflows/workflowParser.ts";
import { WorkflowRunner } from "../../daemon/src/workflows/workflowRunner.ts";
import { validateWorkflow } from "../../daemon/src/workflows/workflowValidator.ts";

function example(path) {
  return readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
}

const guide = example("content/docs/guides/workflow-authoring.mdx");
const examples = Array.from(guide.matchAll(/```yaml[^\n]*\n([\s\S]*?)```/g), (match) =>
  parseWorkflowFromYaml(match[1])
);

test("the landing page and authoring guide use valid workflow definitions", () => {
  expect(examples).toHaveLength(3);
  const landing = parseWorkflowFromYaml(example("examples/implement-review-test.yaml"));
  const reference = example("../public/llms-full.txt");
  const checklist = parseWorkflowFromYaml(reference.match(/```yaml\n([\s\S]*?)```/)[1]);
  expect(checklist).toEqual(examples[0]);
  for (const workflow of [landing, ...examples]) {
    expect(workflow).not.toBeNull();
    expect(validateWorkflow(workflow)).toEqual([]);
  }
});

async function runExample(name, variables) {
  const workflow = examples.find((entry) => entry?.name === name);
  expect(workflow).toBeDefined();
  const database = new Database(":memory:");
  try {
    await database.init();
    createWorkflowDb(database).createWorkflow({ id: name, name, definition: workflow });
    const runner = new WorkflowRunner({ database, sessionManager: {}, eventBus: new EventBus() });
    const id = await runner.start(workflow, undefined, variables);
    await runner.waitForCompletion(id, 2000);
    const execution = runner.getExecution(id);
    expect(execution?.status).toBe("completed");
    return execution.stepResults;
  } finally {
    database.close();
  }
}

test("the introductory checklist executes without provider credentials", async () => {
  const steps = await runExample("Review checklist");
  expect(steps.get("topic[0]").extractedData.message).toBe("Check installation");
  expect(steps.get("topic[1]").extractedData.message).toBe("Check search");
});

test("the scope flag selects parallel checks or a short summary", async () => {
  const full = await runExample("Choose review scope", { scope: "full" });
  expect(full.get("docs").status).toBe("completed");
  expect(full.get("tests").status).toBe("completed");
  expect(full.has("summary")).toBe(false);

  const quick = await runExample("Choose review scope", { scope: "quick" });
  expect(quick.get("summary").status).toBe("completed");
  expect(quick.has("checks")).toBe(false);
});
