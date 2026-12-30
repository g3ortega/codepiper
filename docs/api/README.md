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

## Browse folders

`POST /workspaces/browse` reads one directory on the CodePiper machine. Send `{}` for the daemon user’s home or a body such as `{"path":"~/projects","query":"shop"}`. The path can also be absolute. Use the same path limits as for launching a session, with no `..` segments or line breaks.

The reply contains the absolute `directory`, up to 50 child `folders` with `name` and `linked`, and a `nextOffset`. Pass that value as `offset` with the same options for the next page. A null value ends the list. Search matches names case-insensitively before pagination. Use up to 255 characters without slashes. Set `hidden` to true to include dot folders.

The caller needs the same access as for launching a session. Folder links keep their original names. The daemon skips files and broken links. It returns 400 for invalid inputs, 403 for denied access, 404 for a missing folder or a file and 503 if the listing fails. Browsing leaves workspaces and sessions unchanged.

To bookmark a folder, send its absolute path and a name to `POST /workspaces`. Use `PUT /workspaces/:id` to change either field. Both return 400 if the path you supply points to a file, is missing or fails the directory checks above.

## Find a path in a session

`POST /sessions/:id/paths` starts in the session’s working directory, including a managed worktree. Send `{}` to list the first level. To search inside a folder, send `{"directory":"src","query":"order test"}`. Both words must occur somewhere in the path below `src`, in either order. The search ignores case. Omit `directory` for the root, and leave off the trailing slash when you supply one.

The reply lists up to 30 session-relative names under `paths`. Folder names end in `/`. Repeat the request with `offset` set to `nextOffset` until it is null. With `git: true` a search includes tracked and new files below that folder, except ignored new files. Otherwise only visible entries at that level are listed. File contents, symlinks and submodules are left out.

An invalid request returns 400. An unknown session or missing subfolder returns 404. A managed checkout that fails its identity check returns 409. If the listing fails or times out, the daemon returns 503.

## Sessions

`GET /sessions` accepts `project`, an absolute path of up to 4,096 characters. The match is exact and case-sensitive, ignoring a trailing slash. A managed worktree belongs to the repository that created it. Other sessions use their launch folder. Combine this filter with `provider`, `status`, `tag`, `kept=1` or a literal search in `q`. For example, `/sessions?project=%2Fwork%2Fshop&status=waiting` finds sessions that need you in `/work/shop`.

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
| `UserPromptSubmit`  | Marks the session as working. The text of the prompt is not saved    |
| `Notification`      | Sets `NEEDS_PERMISSION` or `NEEDS_INPUT` and creates the alert       |
| `PermissionRequest` | Checks the policies and answers `allow`, `deny` or `ask`             |
| `Stop`              | Marks the session as ready and creates a "Turn completed" alert      |
| `StopFailure`       | Creates a "Turn failed" alert, when the turn ended with an API error |
| `Interrupt`         | Marks the session as ready. Claude Code 2.1.335 and later send it    |
| `SubagentStop`      | Adds the tokens of a subagent to the session's usage                 |

A subagent can ask for permission while the main turn ends. The session then waits until its question is answered.

Hooks of a copy that `/fork` left in the background are saved but do not change the session. When a person opens that copy in the terminal, its next prompt makes it the conversation of the session.

## Notifications

`{"enabled":false}` at `/sessions/:id/notifications/prefs` silences one session. For the others, the [daemon settings](../features/daemon-settings.md#saved-settings) decide which events create an alert. [Enable Web Push](../operations/production-deployment.md#enable-web-push) has the keys that push needs.

## Policies (individual)

[Permission policies](../../packages/site/src/content/docs/concepts/policies.mdx) explains rules and order, and [POLICY_ENGINE.md](../../packages/daemon/src/sessions/POLICY_ENGINE.md) the matching code. `POST /policies` needs only `name` and `rules`. It rejects rule fields that it does not know.

## Workflows

Send an `id` and a `source`, with the `text` of a [definition](../../packages/daemon/src/workflows/WORKFLOW_DSL.md) and its `format`, `yaml` or `json`. The daemon keeps that text and its comments. A `name` and a `definition` also work. Errors in the definition return `422` with a path for each problem and, for a source, its line. `POST /workflows/validate` makes the same check, saves nothing and returns `200`.

`PUT /workflows/:id` replaces a workflow. It also needs the `revision` that you read. If another save came first, it returns `409`. Creating an ID that exists returns `409` too. Both replies have the saved `workflow`, so after a lost reply you can see whether your text arrived.

A workflow that was saved by an older version still runs, even if this check would refuse it today. `execute` returns `202` at once, so read the execution to follow it. Its `definition` is the one that the run started with, and later edits do not change it.

## WebSocket API

Connect to `/ws` on the dashboard's address. Local clients can also use the separate port in `CODEPIPER_WS_PORT`, `9999` by default. [WEBSOCKET.md](../../packages/daemon/src/api/WEBSOCKET.md) has the messages, and [Terminal input](../features/terminal-flow.md) the limits. After a disconnect, read the session list, subscribe again and look at the terminal before you repeat any input.
