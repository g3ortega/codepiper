# Trace a workflow execution

Start with the [workflow definition](WORKFLOW_DSL.md) and its execution ID. The [HTTP routes](../api/workflowRoutes.ts) store each run and its steps in [SQLite](../db/workflowDb.ts). Read `GET /workflows/:id/executions/:execId` for the recorded state and the definition that the run started with. See the [workflow API](../../../../docs/api/README.md#workflows) for create, run and cancel requests.

## Check a definition without running it

`POST /workflows/validate` makes the check that create and update make. [workflowSource.ts](workflowSource.ts) reads the YAML or JSON text and finds the line of each error. The [parser](workflowParser.ts) needs a name and a list of steps, and [validation](workflowValidator.ts) returns the invalid steps with their paths. A run does not repeat the check, so a workflow from an older version still runs.

```ts
import { parseWorkflow } from "./workflowParser";
import { validateWorkflow } from "./workflowValidator";

const workflow = parseWorkflow(
  JSON.stringify({
    name: "check",
    steps: [{ name: "note", type: "log", message: "Ready" }],
  })
);
if (!workflow) throw new Error("Invalid workflow definition");
console.log(validateWorkflow(workflow));
```

A valid definition produces an empty error list. Check [provider capabilities](../../../../docs/features/provider-capability-matrix.md) before adding waits or extraction. Automated Claude Code steps use API billing and require a key. Interactive-only providers cannot run workflow sessions.

## Follow a step

[WorkflowRunner](workflowRunner.ts) runs top-level steps in order. `start` returns the execution ID while work continues. Passing an ID tells the runner that the caller already created the execution record.

- **session** starts a session, sends the optional prompt, then runs any waits and extractions. Without a wait, this can finish before the provider answers.
- **if** evaluates a condition against the current context and runs the selected branch.
- **parallel** starts the branches together. `waitFor: "all"` waits for all branches, `"any"` waits for the first successful branch and `"none"` returns after starting them. Returning early leaves the other branches running.
- **foreach** runs iterations sequentially. Each sees `${item}` and `${index}`. The runner restores their previous values afterward.
- **log** records the substituted message in the step result.

Use `${steps.review.summary}` when step `review` extracts a value named `summary`. The [runner](workflowRunner.ts) fails the step if a prompt, working directory or condition refers to a missing value. A log message keeps the unresolved placeholder so you can see what was missing.

## Diagnose a stalled or failed run

[WaitConditionPoller](waitConditionPoller.ts) checks the session’s recorded events every 100 ms by default. Any satisfied condition ends the wait. The shortest configured timeout applies to the whole list. A `timeout` condition sets a failure deadline. It never signals success. A wait with no deadline can continue until cancellation.

Before [extracting fields](resultExtractor.ts), the runner asks the transcript tailer to read any final lines. The file watcher can still be waiting for a write notification when the Stop hook arrives. Each extraction uses the same assistant reply. Mark a field [required](WORKFLOW_DSL.md#extract-fields) if a later step depends on it. A malformed JSON value or an absent required field fails the step.

Session failures stop the run unless `onError` requests `continue` or `retry`. `retry.maxAttempts` includes the first attempt. A retry can start another session, so inspect the recorded session IDs before repeating work.

Cancellation marks the execution `cancelled` and active steps `skipped` in one transaction. It interrupts waits and retry delays, then requests stops for unfinished sessions. The runner waits up to one second for those requests. Check the sessions themselves before assuming they exited.

Run these tests from the repository root.

```sh
bun test packages/daemon/src/workflows packages/daemon/src/api/workflowRoutes.test.ts
```
