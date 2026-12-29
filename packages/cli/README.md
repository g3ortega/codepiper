# CodePiper CLI

Start the daemon on the machine where the providers and project files live. The CLI sends commands over a local Unix socket. The process keeps running in tmux when you close the dashboard.

## Start from this checkout

[Install dependencies and build the dashboard](../../README.md#install-from-source-development-checkout). In the repository root, replace `codepiper` in each example with `bun run cli`. The installed npm release has a smaller command set. Check `codepiper --version` and `codepiper <command> --help`.

If this machine has old sessions, [back them up](../../docs/operations/production-deployment.md#back-up-before-an-upgrade) before starting the daemon. This checkout keeps history by default. Run `codepiper retention` to see whether your shell sets a cutoff. To override one for this launch, run the following in one shell.

```sh
CODEPIPER_RETENTION_HOURS=0 codepiper daemon --web
```

Run the following in a second shell. Replace the directory with an absolute path on that machine.

```sh
codepiper doctor
codepiper providers
codepiper start -p claude-code -d /path/to/project --model sonnet --effort high
codepiper sessions
```

To use a different socket, set `CODEPIPER_SOCKET` in both shells before startup. The default is `/tmp/codepiper.sock`. A client with access to the socket can control sessions.

## Return to work

Use the ID in the first column. If an eight-character ID is ambiguous, copy the full ID from `codepiper sessions --json`. A launch reference identifies a creation attempt. A provider conversation ID identifies a conversation inside a particular CLI. Neither replaces the session ID.

| Task                                           | Command                                                |
| ---------------------------------------------- | ------------------------------------------------------ |
| Find this project and its managed worktrees    | `codepiper sessions --project .`                        |
| Find a name, branch or model                   | `codepiper sessions --search payments`                 |
| See which sessions need attention              | `codepiper sessions --waiting`                         |
| Find sessions tagged for review                | `codepiper sessions --tag review`                      |
| Find a terminal waiting for permission         | `codepiper sessions --status NEEDS_PERMISSION`         |
| Check a launch after losing its reply          | `codepiper sessions --launch-id UUID --json`           |
| Attach to a running session                    | `codepiper attach ID`                                  |
| Inspect the requested and observed models      | `codepiper model ID`                                   |
| Type a line without submitting it              | `codepiper send ID --draft -- "check this assumption"` |
| Submit a prompt                                | `codepiper send ID -- "Explain the failing test"`      |
| Press a key                                    | `codepiper keys ID escape`                             |
| Stop a terminal                                | `codepiper stop ID`                                    |
| Exclude a session from automatic cleanup       | `codepiper keep ID`                                    |
| List the protected history                     | `codepiper sessions --kept`                            |
| Remove protection from a session               | `codepiper keep ID --off`                              |
| Delete one stopped session's history           | `codepiper delete ID`                                  |

Check a launch before retrying it. A missing record can mean the launch is still starting. The [launch guide](../../docs/features/session-launch.md) covers recovery, including a lost browser reply.

A draft goes directly into the running CLI. Check that the terminal is at a prompt before typing. A provider permission request blocks composed prompts when the daemon knows about it. Direct terminal input still reaches the program. Check the pane after a lost response before sending the same text twice.

## Find an earlier decision

```sh
codepiper history ID --role assistant --search "rounding"
codepiper history ID --before 320 --role assistant --search "rounding"
codepiper history ID --around 310
codepiper history ID --events --source hook --limit 10 --json
codepiper logs ID --tail 25 --follow
```

[History](../../docs/features/history.md) reads stored messages and events in pages. A search reads on until it finds something. For the next page, use the cursor with the original filters. Open context with `--around` and no filters.

`logs` follows stored events. `tail` reads a local output log when one exists. To see a live screen, use the dashboard or attach to the tmux session.

## Compare two approaches

```sh
codepiper providers --models codex
codepiper parallel start -d /path/to/project -p codex -p claude-code --label "Rounding rules"
codepiper parallel list
```

Each terminal gets a separate worktree at the same commit. Enter the task in each terminal. [Review and clean up](../../docs/features/parallel-sessions.md) the checkouts separately. Keeping session history has no effect on Git cleanup.

## Other commands

- Use [model settings](../../docs/features/models.md) to choose a model per terminal or use a provider’s default.
- [Workflows](../daemon/src/workflows/WORKFLOW_DSL.md) run named steps. Automated Claude sessions require API billing.
- `auth` manages dashboard access. `env-set` and `workspace` manage reusable launch settings.
- `policy`, `policy-set` and `audit` control and inspect [policy decisions](../daemon/src/sessions/POLICY_ENGINE.md).
- `analytics` reports recorded usage and [estimated costs](../../docs/api/metrics-and-maintenance.md). Missing rates stay unknown.

See [CLI tests](TESTING.md), the [API reference](../../docs/api/README.md) and [troubleshooting](../../docs/operations/troubleshooting.md).
