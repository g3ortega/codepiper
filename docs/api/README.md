# Daemon API

Use the Unix socket on the daemon host. The dashboard serves the same API under `/api` and upgrades WebSockets at `/ws`. In the examples below, replace `:id` with a full ID. The CLI resolves unambiguous short IDs before it makes a request.

```sh
socket="${CODEPIPER_SOCKET:-/tmp/codepiper.sock}"
curl -fsS --unix-socket "$socket" http://localhost/health
curl -fsS --unix-socket "$socket" http://localhost/providers
curl -fsS --unix-socket "$socket" 'http://localhost/sessions?kept=1'
```

The [route table](../../packages/daemon/src/api/server.ts) defines the accepted methods and paths. Requests with a body use JSON unless a route specifies multipart data. On failure check the HTTP status and the `error` field. After an uncertain write, check the current state before retrying.

## Authentication

Access to the local socket grants control of the daemon. Restrict it to the owner. For another machine, use [SSH forwarding](../operations/production-deployment.md). The daemon listens on loopback.

1. Open the dashboard. `GET /auth/status` reports whether setup, sign-in or MFA enrollment is pending.
2. On first startup, use the generated password in the daemon terminal. `POST /auth/login` starts enrollment and issues an onboarding cookie.
3. `POST /auth/mfa/setup` supplies the QR code and secret. `POST /auth/mfa/verify` finishes enrollment and issues a session cookie.
4. On later visits, use `POST /auth/login` with password and authenticator code. Use `POST /auth/logout` to close the current session.

`GET /auth/sessions` lists sessions. `POST /auth/sessions/revoke-all` invalidates them and `POST /auth/password` changes the password. Password recovery and MFA reset use the socket-only routes `POST /auth/cli/reset-password` and `POST /auth/cli/reset-mfa`. Use `codepiper auth --help` on the host.

Browser writes and WebSocket upgrades check the request origin. When using a reverse proxy, forward the upgrade and configure `CODEPIPER_ALLOWED_ORIGINS` for the public origin. Enable `CODEPIPER_TRUST_PROXY_HEADERS=1` only behind a trusted proxy that replaces client-supplied forwarding headers.

## HTTP API

### Health and version

- `GET /version` returns the package and runtime versions. `GET /providers` reports supported launch options. Run `codepiper doctor` on the host to check installed executables.
- `GET /health` includes `zombieSessionCount`. A saved active record with no managed runtime and no live tmux pane needs reconciliation.
- `GET /health`, `GET /sessions` and `GET /sessions/:id` can return `tmuxUnavailable: true`. A saved status may then be stale. Recheck before starting a replacement.
- `GET /metrics` serves [Prometheus gauges](metrics-and-maintenance.md).

### Session management

Use a unique [launch reference](session-launches.md) for each intentional creation. If the response is lost, read `GET /session-launches/:launchId`. A reference is a lookup key. It cannot reopen a provider conversation.

```http
POST /sessions HTTP/1.1
Content-Type: application/json
X-CodePiper-Launch-ID: cf61cfe6-cebf-4eeb-8761-1cc8f819b50f

{"provider":"claude-code","cwd":"/projects/example","model":"sonnet","effort":"high"}
```

Optional launch fields include `billingMode`, `envSetIds`, `env`, `args` and `dangerousMode`. [Provider support](../features/provider-capability-matrix.md) varies. Use `POST /sessions/validate` to check the directory and `POST /sessions/validate-git` to check the repository. A `worktree` can specify `branch`, `createBranch`, `startPoint` and `keep`.

| Request                      | Result                                                                                                                            |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `GET /sessions`              | Live and saved sessions. Combine [filters](../features/session-library.md) such as `q`, `tag`, `provider`, `status` and `kept=1`. |
| `GET /sessions/:id`          | One session.                                                                                                                      |
| `PUT /sessions/:id/name`     | Set `{"name":"Review"}`. Use `null` as the name to go back to the generated label.                                                |
| `PUT /sessions/:id/tags`     | Replace all tags with `{"tags":["review"]}`. Send an empty list to clear them.                                                    |
| `PUT /sessions/:id/keep`     | Send `{"kept":true}` to protect history from automatic deletion.                                                                  |
| `POST /sessions/:id/stop`    | Request graceful termination.                                                                                                     |
| `POST /sessions/:id/kill`    | Force termination. If the daemon cannot confirm termination, it returns `503` and keeps the record.                               |
| `POST /sessions/:id/recover` | Reconnect to an existing tmux process.                                                                                            |
| `POST /sessions/:id/resume`  | Reopen a known provider conversation. A worktree conflict can return `409`.                                                       |

To start from a known provider ID, add `"providerResume":{"mode":"resume","providerSessionId":"…" }` to a new session request. Use `"fork"` for a separate conversation. See [recovery rules](../features/session-launch.md#recover-or-resume).

### Models

`GET /providers/codex/models` reads the installed CLI's bundled list. `GET /sessions/:id/model` separates a launch request from observed replies. `PUT /sessions/:id/model` returns `409`. Use the provider’s picker in an empty terminal prompt. See [model fields, effort and errors](models.md).

### Session input

```http
POST /sessions/abc-123/send HTTP/1.1
Content-Type: application/json

{"text":"Inspect the failing test","newline":false}
```

`newline` defaults to `false` on the API. Set it to `true` to press Enter after the text. The CLI's `send` command requests Enter by default. For one line without Enter, use `codepiper send ID --draft -- "Inspect the failing test"`.

The daemon serializes composed prompts per session. When a known permission question blocks submission, `409` includes `textDelivered`. With `true` the text reached the terminal before CodePiper withheld Enter. Inspect the pane. With `false` the daemon withheld the text too. A missing response leaves delivery unknown.

- `POST /sessions/:id/keys` sends a sequence such as `{"keys":["escape"]}`.
- `POST /sessions/:id/upload-image` accepts multipart field `image`, up to 10 MiB of PNG, JPEG, GIF or WebP. Keep the returned `path` for the prompt. The server chooses a distinct path for each upload. Uploading alone does not submit input.

### Session terminal

`GET /sessions/:id/output` returns a screen snapshot. `POST /sessions/:id/resize` takes `cols` and `rows`. Under `/sessions/:id/terminal`, use `GET /info` for dimensions, mode and scroll position. Use `POST /mode`, `/scroll` and `/search` to move through scrollback. `POST /transcribe` handles voice input.

### Events & logs

`POST /sessions/:id/history` reads [bounded pages with search and context](history.md). Use this for the conversation and event inspector. A cursor can advance even on a page with no matching rows.

`GET /sessions/:id/events` returns stored events. Filter by `source` or `type`. Use `since` for IDs above a cursor or `before` for IDs below it. Set `order=desc` and a `limit` for the newest events. `GET /sessions/:id/transcript/events` reads the transcript stream. [CLI logs](../../packages/cli/README.md#find-an-earlier-decision) present the selected events in chronological order.

### Parallel runs and Git

[Parallel runs](parallel.md) have their own IDs. `POST /parallel` creates the group, `GET /parallel` lists it and `GET /parallel/:id` compares the slots. Read a patch at `GET /parallel/:id/diff` or the summary at `GET /parallel/:id/report.zip`. [Retained checkouts](retained-worktrees.md) can outlive the group.

Under `/sessions/:id/git`, read `/status`, `/branches`, `/log`, `/diff`, `/diff-stat`, `/file` and `/file-raw` with GET. Use POST for `/stage` and `/unstage`. Check the [files and review notes](../features/review.md) before changing the index.

### Notifications

`GET /notifications` accepts `sessionId`, `eventType`, `unreadOnly`, `before` and `limit` (1–200). `GET /notifications/counts` supplies the unread totals. Mark one with `POST /notifications/:id/read` or a session's alerts with `POST /notifications/read` and `{"sessionId":"abc-123","readSource":"open_session"}`.

Read or update `/sessions/:id/notifications/prefs` with GET or PUT. For example, `{"enabled":false}` silences the session. [Global defaults](../features/daemon-settings.md) control which events create alerts.

For browser push, set `CODEPIPER_PUSH_ENABLED=1` and configure the daemon's `CODEPIPER_PUSH_PUBLIC_KEY` and `CODEPIPER_PUSH_PRIVATE_KEY`. Build the dashboard with the matching `VITE_PUSH_PUBLIC_KEY`. Use a secure browser context. Keep private keys on the daemon.

| Request                                    | Purpose                                                         |
| ------------------------------------------ | --------------------------------------------------------------- |
| `GET /notifications/push/status`           | Inspect push availability.                                      |
| `GET /notifications/push/subscriptions`    | List registered subscriptions.                                  |
| `PUT /notifications/push/subscriptions`    | Register the browser’s subscription with its endpoint and keys. |
| `DELETE /notifications/push/subscriptions` | Remove the given `endpoint`.                                    |
| `POST /notifications/push/test`            | Send a test notification to registered devices.                 |

### Hooks

`POST /hooks/claude` requires `X-CodePiper-Secret`. [The forwarder](../../packages/cli/src/commands/hook-forward.md) handles this for managed Claude sessions.

| Claude event        | Daemon action                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `SessionStart`      | Associate the provider conversation and transcript with the session.                                                                        |
| `Notification`      | Read `notification_type`. A permission prompt sets `NEEDS_PERMISSION` and an idle prompt sets `NEEDS_INPUT`.                                |
| `PermissionRequest` | Evaluate `tool_name` and `tool_input`. The forwarder returns allow or deny through Claude’s hook. An ask leaves the prompt to the operator. |
| `Stop`              | Finish the turn and create the configured alert. A later idle prompt for the same turn need not alert twice.                                |

### Policies (individual)

Manage `/policies` and `/policy-sets` with GET and POST. Use GET, PUT or DELETE on an individual `/:id`. Read or replace a direct session policy at `/sessions/:id/policy`. Check [how rules match](../../packages/daemon/src/sessions/POLICY_ENGINE.md) before applying a rule.

- `POST /policy-sets/:id/policies` adds a member. `DELETE /policy-sets/:id/policies/:policyId` removes it.
- `GET /sessions/:id/policy-sets` lists assignments. Use POST to assign a set and DELETE with `/:setId` to remove the assignment.
- `GET /sessions/:id/effective-policies` shows the resulting rules. `GET /policy-decisions` reads the audit history.

### Daemon settings and workspaces

Read and update [`/settings/daemon`](../features/daemon-settings.md) with GET and PUT. `POST /settings/daemon/restart` returns `202` when accepted. Manage `/workspaces` and `/env-sets` with GET and POST on the collection and GET, PUT or DELETE on a single `/:id`.

### Analytics

`GET /analytics/overview` includes [token counts and pricing coverage](metrics-and-maintenance.md#estimate-token-costs). Also available under `/analytics` are `/activity-timeline`, `/tokens-by-model`, `/token-usage`, `/sessions-by-provider`, `/tool-usage` and `/policy-decisions`. Use `range=today`, `7d`, `30d` or `all`. The default is `7d`.

### Workflows

`POST /workflows` accepts an `id`, a `name` and a [definition](../../packages/daemon/src/workflows/WORKFLOW_DSL.md). Read the collection or a single workflow with GET. DELETE operates on `/workflows/:id`.

`POST /workflows/:id/execute` starts a run. `GET /workflows/:id/executions` lists runs. Read one at `GET /workflows/executions/:executionId` or append `/cancel` and use POST to request cancellation. Both routes also work under `/workflows/:id/executions/:executionId`.

## WebSocket API

Connect to `/ws` on the authenticated dashboard origin. Send `{"op":"subscribe","topic":"sessions"}` to follow changes to the list. Read the [wire protocol](../../packages/daemon/src/api/WEBSOCKET.md) for terminal subscriptions, input acknowledgments, frame sequences and replay.

After a disconnect, refresh the session list and subscribe again. Read the [delivery rules](../features/terminal-flow.md) before retrying any input whose acknowledgment was lost.
