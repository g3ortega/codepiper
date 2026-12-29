# CodePiper daemon

The daemon opens the local socket, manages provider processes in tmux and saves session history in SQLite. The CLI and dashboard control the same sessions.

## Runtime dependencies

Install Bun 1.5 or later, tmux 3 or later and at least one of `claude`, `codex` or `opencode`. Claude Code hooks need 2.1.101 or later. OpenCode must accept `--standalone`. Git provides worktrees, diffs and file review. Use Node 24 when building the dashboard. The [setup guide](../../README.md#try-a-session) starts the local build.

## Start and inspect

Run in the repository root. Start with the [read-only preview](../../docs/api/metrics-and-maintenance.md#keep-history-during-an-upgrade) when returning to an old database.

```sh
bun run cli retention
bun run cli daemon --web
```

In a second shell, use `bun run cli doctor`, `bun run cli providers` and `bun run cli sessions`. To run without serving dashboard assets, omit `--web`. For [remote access](../../docs/operations/production-deployment.md), forward the required ports over SSH and protect the local socket.

| Setting                         | Purpose                                                                                                                         |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `CODEPIPER_SOCKET`              | Local control socket, normally `/tmp/codepiper.sock`                                                                            |
| `CODEPIPER_DB_PATH`             | SQLite file, normally `~/.codepiper/codepiper.db`                                                                               |
| `CODEPIPER_RETENTION_HOURS`     | Expire eligible stopped and crashed sessions after this many hours. Unset or zero keeps all history. |
| `CODEPIPER_CLEANUP_INTERVAL_MINUTES` | With an expiry limit, set 1 to 1440 to repeat cleanup while running. Leave unset for startup only. |
| `--port`, `CODEPIPER_HTTP_PORT` | Dashboard HTTP port                                                                                                             |
| `CODEPIPER_WS_PORT`             | WebSocket port                                                                                                                  |

[Daemon settings](../../docs/features/daemon-settings.md) persist between starts. **Preserve sessions** controls what happens to live processes on shutdown. **Keep history** protects one record from cleanup. A **kept worktree** stays on disk after stopping the process. These are separate choices.

## Follow a session

1. [Server](src/api/server.ts) selects a handler. [Session routes](src/api/routes.ts) validate the request and apply provider-specific rules.
2. [SessionManager](src/sessions/sessionManager.ts) reserves an ID and directory before starting a process. [Provider adapters](src/providers/registry.ts) build an argument vector.
3. [TmuxSession](src/sessions/tmuxSession.ts) writes input and captures the terminal. [WebSocket messages](src/api/WEBSOCKET.md) carry changes to subscribers.
4. [Transcript tailing](src/sessions/TRANSCRIPT_TAILING.md) records complete lines. [Database](src/db/README.md) ties usage and offsets to accepted events.
5. [Startup recovery](src/sessions/sessionRecovery.ts) checks live panes before treating an old session as stopped.

## Diagnose a failure

| Symptom                          | Look here                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------ |
| Browser lost the launch reply    | [Launch references](../../docs/api/session-launches.md)                        |
| A terminal survived a restart    | [Recovery and resume](../../docs/features/session-launch.md#recover-or-resume) |
| A prompt or tool was blocked     | [Policy decisions](src/sessions/POLICY_ENGINE.md)                              |
| Model or history data is missing | [Provider limits](../../docs/features/provider-capability-matrix.md)           |
| A checkout outlived the session  | [Retained worktrees](../../docs/api/retained-worktrees.md)                     |
| A workflow step is waiting       | [Workflow execution](src/workflows/README.md)                                  |

Run `bun test packages/daemon/src` for the package and `bun run check` for the repository. See [end-to-end scenarios](../../scripts/README.md) and the [API reference](../../docs/api/README.md).
