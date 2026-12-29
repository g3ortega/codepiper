# API notes

The [REST reference](../../packages/site/src/content/docs/api/rest.mdx) lists the routes and their fields. This page has the behavior that a table does not show. The [route table](../../packages/daemon/src/api/server.ts) in the source is the final word.

Paths are for the Unix socket. Over HTTP, put `/api` before them.

```sh
socket="${CODEPIPER_SOCKET:-/tmp/codepiper.sock}"
curl -fsS --unix-socket "$socket" http://localhost/health
curl -fsS --unix-socket "$socket" 'http://localhost/sessions?kept=1'
```

## Authentication

Anyone who can open the socket controls the daemon. HTTP needs a dashboard session, as a cookie or as `Authorization: Bearer <token>`.

1. `GET /auth/status` tells you whether to set a password, sign in or set up two-factor.
2. The first `POST /auth/login`, with the password printed by the daemon, gives a cookie that only allows setup.
3. `POST /auth/mfa/setup` returns the secret, and `POST /auth/mfa/verify` ends setup and gives the session cookie.
4. Later, `POST /auth/login` takes the password and `totpCode`.

The daemon checks the origin of browser writes and WebSocket connections against [`CODEPIPER_ALLOWED_ORIGINS`](../features/daemon-settings.md#environment-variables).

## Sessions

- When a reply to `POST /sessions` is lost, look up its [launch reference](session-launches.md) before you try again.
- `tmuxUnavailable: true` in `GET /health`, `GET /sessions` or `GET /sessions/:id` means that tmux did not answer, so the status may be old.
- `zombieSessionCount` in `GET /health` counts active records without a terminal.
- `POST /sessions/:id/send` with `raw: true` sends live keys and skips the check for an open question. It cannot be used with `newline: true`.
- The daemon removes text from the database files when it [deletes a session](metrics-and-maintenance.md#delete-history).

## Events & logs

[History](history.md) reads searchable pages and is the better choice for people. `GET /sessions/:id/events` returns whole events in ID order. `codepiper logs` uses it to [follow a session](../../packages/cli/README.md#find-an-earlier-decision).

## Hooks

`POST /hooks/claude` needs the `X-CodePiper-Secret` header. [The forwarder](../../packages/cli/src/commands/hook-forward.md) calls it.

| Claude Code event   | What the daemon does                                                 |
| ------------------- | -------------------------------------------------------------------- |
| `SessionStart`      | Saves the conversation ID and transcript path                        |
| `Notification`      | Sets `NEEDS_PERMISSION` or `NEEDS_INPUT` and creates the alert       |
| `PermissionRequest` | Checks the policies and answers `allow`, `deny` or `ask`             |
| `Stop`              | Creates a "Turn completed" alert                                     |
| `StopFailure`       | Creates a "Turn failed" alert, when the turn ended with an API error |

## Notifications

`{"enabled":false}` at `/sessions/:id/notifications/prefs` silences one session. For the others, the [daemon settings](../features/daemon-settings.md#saved-settings) decide which events create an alert. [Enable Web Push](../operations/production-deployment.md#enable-web-push) has the keys that push needs.

## Policies (individual)

[Permission policies](../../packages/site/src/content/docs/concepts/policies.mdx) explains rules and order, and [POLICY_ENGINE.md](../../packages/daemon/src/sessions/POLICY_ENGINE.md) the matching code. `POST /policies` needs only `name` and `rules`. It rejects rule fields that it does not know.

## Workflows

The body has an `id`, a `name` and a [`definition`](../../packages/daemon/src/workflows/WORKFLOW_DSL.md). A body that is not a workflow returns `400`, and invalid steps return `422` with a path for each problem. `execute` returns `202` at once, so read the execution to follow it.

## WebSocket API

Connect to `/ws` on the dashboard's address. Local clients can also use the separate port in `CODEPIPER_WS_PORT`, `9999` by default. [WEBSOCKET.md](../../packages/daemon/src/api/WEBSOCKET.md) has the messages, and [Terminal input](../features/terminal-flow.md) the limits. After a disconnect, read the session list, subscribe again and look at the terminal before you repeat any input.
