# Provider capability matrix

Use `codepiper providers` to see the daemon's supported providers. Run `codepiper doctor` on the daemon host to check the installed CLIs.

## Session and runtime capabilities

| Capability                              | Claude Code    | Codex             | OpenCode          |
| --------------------------------------- | -------------- | ----------------- | ----------------- |
| Provider ID                             | `claude-code`  | `codex`           | `opencode`        |
| Terminal                                | tmux           | tmux              | tmux              |
| Recover a live tmux session             | Yes            | Yes               | Yes               |
| Native hook events                      | Yes            | No                | No                |
| Policy channel                          | `native-hooks` | `input-preflight` | `input-preflight` |
| Dangerous mode                          | Yes            | Yes               | No                |
| Extra provider arguments                | Yes            | Yes               | No                |
| Resume or fork by provider session ID   | Yes            | Yes               | No                |
| Transcript tailing                      | Yes            | No                | No                |
| [Model and effort at launch](models.md) | Yes            | Yes               | No                |
| Change model in the running CLI         | `/model`       | `/model`          | `/models`         |
| Metrics channel                         | `transcript`   | `pty` (partial)   | `none`            |
| Conversation, logs and events views     | Yes            | No                | No                |

## Run OpenCode

Install the [OpenCode CLI](https://opencode.ai/docs/cli/) on the daemon host. Its `opencode --help` must list `--standalone`. Make sure the daemon can find the executable on its `PATH`.

```sh
codepiper start -p opencode -d /path/to/repo
codepiper attach <session-id>
```

In the dashboard, choose **New Session**, select **OpenCode**, then choose the working directory. CodePiper starts `opencode --standalone` there with a private server for that terminal. OpenCode manages its own configuration, sign-in and permission prompts. CodePiper sends no startup prompt or approval keystroke.

Use [OpenCode's terminal commands](https://opencode.ai/docs/cli/tui/) to select a model with `/models` or return to a conversation with `/sessions`. **Recover** reconnects to a live tmux process after a daemon restart. If the process has exited, start a new OpenCode terminal in the same project and use `/sessions`.

The session API accepts `{"provider":"opencode","cwd":"/absolute/project/path"}`. It returns `400` for nonempty `args`, `providerResume`, or `dangerousMode: true`. A model switch through CodePiper returns `409`. Session counts are available, but CodePiper does not report OpenCode token usage or cost.

## Policy and workflow limits

CodePiper evaluates the requests that reach Claude’s [PermissionRequest hook](https://code.claude.com/docs/en/hooks#permissionrequest). In auto mode Claude can run lower-risk commands without asking. Those calls never reach CodePiper’s rules. Choose the appropriate [permission mode](https://code.claude.com/docs/en/permission-modes) before relying on a policy.

For Codex and OpenCode, CodePiper checks text, keys and pasted input sent through its HTTP or WebSocket API. An explicit `deny` or `ask` rule blocks dispatch. The default `ask` action allows input when no rule matches. These checks cover terminal input. They do not inspect the provider's tool calls or a direct tmux attachment.

| Workflow feature                              | Claude Code | Codex | OpenCode |
| --------------------------------------------- | ----------- | ----- | -------- |
| Session steps                                 | Yes         | Yes   | No       |
| Wait for hook events                          | Yes         | No    | No       |
| Transcript extraction                         | Yes         | No    | No       |
| Retry, conditional and parallel session steps | Yes         | Yes   | No       |

Use timeout waits for Codex steps. OpenCode is interactive only. The daemon rejects OpenCode workflow steps before launch.
