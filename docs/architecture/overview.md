# What happens to a session

A CodePiper session has a database record and, while running, a provider process in tmux. Closing a browser tab leaves the process alone. A stopped process can still have searchable history. A surviving process can keep working during a daemon restart.

```text
CLI ── Unix socket ──┐
                     ├── daemon ── session manager ── tmux ── provider
browser ─ HTTP /api ─┘      │                              │
        └ WebSocket /ws ────┤                              │
                          SQLite ◀── Claude hooks and transcript
```

## Launch

[Session routes](../../packages/daemon/src/api/routes.ts) check the provider, absolute working directory and requested options. The [registry](../../packages/daemon/src/providers/registry.ts) describes what each provider can do. The daemon checks model and effort together before creating a terminal. A provider alias can resolve differently across installations. Only an observed transcript reply establishes what a provider used.

| Identifier               | What it identifies                              | What to do with it                                        |
| ------------------------ | ----------------------------------------------- | --------------------------------------------------------- |
| Launch reference         | One request to create a session or parallel run | Look up the outcome after losing the reply.               |
| CodePiper session ID     | A record on this daemon                         | Attach, stop, recover, query history or change retention. |
| Provider conversation ID | A conversation known to Claude Code or Codex    | Resume it or fork a new one.                              |
| Git branch and commit    | The files the provider sees                     | Verify the checkout before resuming or removing it.       |

A [launch reference](../api/session-launches.md) is recorded before slow work begins. The [session manager](../../packages/daemon/src/sessions/sessionManager.ts) reserves the ID and coordinates managed worktrees. [TmuxSession](../../packages/daemon/src/sessions/tmuxSession.ts) creates a short-lived placeholder before it runs the provider. When the last tmux server exits, a client can lose the reply. Retrying a placeholder is safe. Running an agent command twice could duplicate work or charges.

A [parallel run](../api/parallel.md) resolves the base commit once and creates each slot separately. Some terminals may succeed when others fail. Keep the per-slot result, including the model request and actual checkout.

## Input and output

The browser subscribes on [WebSocket](../../packages/daemon/src/api/WEBSOCKET.md). Captures include the pane and cursor. Slow readers can skip intermediate screens. Reconnecting clients request replay from the last applied sequence. [Delivery rules](../features/terminal-flow.md) bound paused input and incomplete pastes.

Composed prompts and keys share a per-session queue. A multiline prompt uses bracketed paste when the program enables it. Before pressing Enter, the daemon rechecks whether the session closed or a permission question arrived. A client that lost the reply cannot assume the text is safe to resend.

A detached tmux pane cannot grow beyond its window. Resize the window and defer the last requested size during scrollback. Recovery reads the live window. `output.log` holds the latest visible frame. For prior decisions use [history](../features/history.md).

## Events and policies

Claude sends hooks through a generated script on the host. The [hook route](../../packages/daemon/src/api/hooks.ts) authenticates the call. A permission request carries a tool and its input. A notification indicates whether the user is being asked for permission or for another instruction. These events have different jobs.

The daemon saves accepted events in SQLite. The [in-process event bus](../../packages/core/src/eventBus.ts) notifies subscribers, including the browser and push delivery. A listener cannot consume another listener's notification. The database holds the record needed after a restart.

Claude’s hooks cover requests it actually makes. For Codex and OpenCode, [policies](../../packages/daemon/src/sessions/POLICY_ENGINE.md) check input through the daemon. Direct tmux input and native decisions inside the CLI bypass those input checks.

## History

The [tailer](../../packages/daemon/src/sessions/TRANSCRIPT_TAILING.md) reads complete JSONL records. A checkpoint belongs to the accepted records. The [history reader](../api/history.md) limits how much it scans per request and returns cursors. A sparse filter can therefore yield an empty page with more history available.

[SQLite](../../packages/daemon/src/db/README.md) uses WAL on file-backed databases when available. The daemon sets a busy timeout and keeps foreign keys enabled. Earlier databases gain the missing settings and usage columns in a transaction. A reply that produced multiple tool blocks remains visible as separate events. The [usage view](../../packages/daemon/src/db/usageRequests.ts) accounts for the reply once.

## Recovery and shutdown

1. Check for the original terminal. If tmux cannot answer, leave the saved state alone and report the uncertainty.
2. If the terminal is live, adopt the existing pane. Read the record again after the probe. A permission request may have arrived in the meantime.
3. If it is gone, [resume](../features/session-launch.md#recover-or-resume) only with a known provider ID. Never assume the parent ID belongs to its fork. An automatically removed clean checkout also requires a matching repository, branch and commit before restoration.
4. On graceful shutdown, `preserveSessions` controls the running processes. [Kept history](../features/session-library.md#keep-history) protects individual records from expiry. [Worktree retention](../features/parallel-sessions.md#recovery-and-cleanup) controls files separately.

The [development review](refresh.md) describes failure cases. [Run the recovery fixtures](../../scripts/README.md#terminal-recovery) before changing the order of these steps.
