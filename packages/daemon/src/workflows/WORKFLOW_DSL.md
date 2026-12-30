# Write a workflow

A workflow is a named list of steps. Start with a log, which needs no provider, API key or files. In the dashboard, choose **Workflows**, enter a new ID and paste this YAML. The editor also accepts JSON.

```yaml
name: Check a release
steps:
  - name: report
    type: log
    message: "Checking ${branch}"
```

Save it as `check.yaml` to try the same definition from the CLI. Use an unused ID.

```sh
codepiper workflow create check.yaml --id check-release
codepiper workflow run check-release --var branch=main
```

Use the returned execution ID with `codepiper workflow status ID` or `codepiper workflow logs ID`. The first command reports progress. The second includes step results, which can contain excerpts from private files.

**Edit** in the dashboard changes the saved text and keeps its comments. Runs that started before the edit keep their own steps.

## Pass a reply to the next step

This example starts one Claude Code session. Configure `ANTHROPIC_API_KEY` in the daemon environment before running it. A workflow uses API billing even if you use a subscription in the interactive terminal. Use a checkout you are comfortable letting the provider read. Set the run variable `CWD` to its absolute path.

```yaml
name: Review a change
steps:
  - name: review
    type: session
    provider: claude-code
    model: sonnet
    effort: high
    cwd: ${CWD}
    prompt: |
      Review the current diff without editing files.
      Return one line starting with FINDING: followed by the most important
      issue. Return FINDING: none if you have no findings.
    wait:
      - type: stop
        timeout: 120000
    extract:
      finding:
        type: regex
        pattern: "FINDING: (.+)"
        required: true
  - name: report
    type: log
    message: "First finding — ${steps.review.finding}"
```

`model` and `effort` are optional [launch settings](../../../../docs/features/models.md). Leave both out for provider defaults. A Codex step can start a terminal and send input. It cannot wait for Claude hooks or extract a transcript. A [policy](../sessions/POLICY_ENGINE.md) that blocks `terminal_input` fails the step before its prompt is typed. Use OpenCode interactively.

For a session step, put `cwd`, `args` and `env` on the step itself. The working directory and prompt accept variables. Arguments are an array of strings and environment values are strings. Leave credentials out of saved definitions.

## Decide when to continue

A session without `wait` can complete its step while the provider is still working. With multiple conditions the first match wins. Set a deadline in milliseconds. The smallest specified timeout applies to the whole wait.

| Condition           | What the runner observes                                                           |
| ------------------- | ---------------------------------------------------------------------------------- |
| `stop`              | Claude ended a turn. Use this to read the reply.                                   |
| `idle_prompt`       | Claude has been waiting for more input, often for about a minute.                  |
| `permission_prompt` | Claude needs a permission decision. The wait does not grant permission.            |
| `event`             | An event matching the supplied `eventType`.                                        |
| `timeout`           | Adds a deadline. Expiry fails the wait, including when this is the only condition. |

## Extract fields

Each entry under `extract` names a field. All fields use the same final assistant text. The runner skips user prompts, tool records and side conversations. Earlier `AssistantMessage` fragments are joined in event order for compatibility.

- `regex` takes a `pattern`. No capture groups returns the match. One group returns a string. More groups return an array.
- `jsonpath` takes a `path` such as `$.checks[0].name`. Ask for a JSON reply without Markdown fences.
- A missing match returns `null`. Set `required: true` to fail the step on a missing or blank value. Zero and false are valid values. Malformed JSON fails a JSONPath step.

## Branch and repeat

Step names identify results, so give each one a unique name. Refer to run variables as `${name}` and earlier results as `${steps.stepName.field}`. The CLI passes `--var` values as strings. The dashboard accepts a JSON object and can pass arrays.

```yaml
name: List affected packages
steps:
  - name: packages
    type: foreach
    items: ${packages}
    step:
      name: report
      type: log
      message: "Package ${index} — ${item}"
```

- `foreach` runs `step` once per item, in order. `index` starts at zero.
- `if` evaluates a value or a comparison, for example `'${steps.tests.failures} > 0'`. Put lists of steps in `then` and optionally `else`.
- `parallel` runs its `steps` concurrently. Set `waitFor` to `all`, `any` for the first success, or `none` to continue immediately. A branch can keep working after the workflow continues. Separate the working directories of concurrent writers.

## Stop or retry

A failed session normally stops the run. Use `onError: continue` to proceed without its result or `onError: retry` with `retry: { maxAttempts: 2, delay: 1000 }` to try once more. The delay is in milliseconds. Retrying can start another session, repeat edits and incur charges.

`codepiper workflow cancel ID` interrupts waits and requests stops for unfinished sessions. Check `codepiper sessions` and the diff before rerunning. Cancellation cannot undo changes already made.

See the [runnable examples](builtin/README.md) and [execution troubleshooting](README.md).
