# Workflow examples

These files are templates. Save one from the dashboard or create a workflow from the repository root. Set `CWD` to the absolute path on the daemon host. Configure `ANTHROPIC_API_KEY` on that host first. Each session can incur API charges.

| File                                        | Inputs           | What it does                                                                                                |
| ------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------- |
| [Sequential review](sequential-review.yaml) | `CWD`, `FEATURE` | Implements one change, asks a second session for a finding and starts a fixer only when there is a finding. |
| [Parallel research](parallel-research.yaml) | `CWD`, `TOPIC`   | Reads three sources concurrently, then passes the three summaries to a fourth session.                      |
| [Test and fix](test-and-fix.yaml)           | `CWD`            | Runs tests, checks the number of failures and asks for a fix and a rerun if needed.                         |

Try the review in a disposable checkout.

```sh
codepiper workflow create packages/daemon/src/workflows/builtin/sequential-review.yaml --id review
codepiper workflow run review --var CWD="$PWD" --var FEATURE="Add a test for an empty search"
```

Each step starts its own conversation. The files on disk and the [explicitly extracted values](../WORKFLOW_DSL.md#extract-fields) carry information to the next session. A model can misreport a count or overlook a change. Check the diff and run the tests yourself before using the result.
