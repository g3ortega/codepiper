# How CodePiper works

The daemon starts each provider in tmux and saves history in SQLite. The browser only shows copies that it can fetch again. That is why a terminal survives a closed tab, and a restart of the daemon when you ask for it.

```text
CLI ── Unix socket ──┐
                     ├── daemon ── session manager ── tmux ── provider
browser ─ HTTP /api ─┘      │                              │
        └ WebSocket /ws ────┤                              │
                          SQLite ◀── Claude hooks and transcript
```

```mermaid
sequenceDiagram
    participant U as CLI or dashboard
    participant D as Daemon
    participant T as tmux
    participant S as SQLite
    U->>D: Create session
    D->>D: Check provider, options and folder
    D->>T: Open a placeholder, then run the provider once
    D->>S: Save the session
    D-->>U: Session ID
    loop While someone watches
        T-->>D: Screen and exit state
        D-->>U: Screen with a sequence number
    end
    opt Claude Code
        D->>S: Save events, usage and read position together
        D-->>U: Notify subscribers
    end
    U->>D: Reconnect after a daemon restart
    D->>T: Find terminals that still run
    D-->>U: State and history
```

## Four identifiers

| Identifier        | Names                                                            |
| ----------------- | ---------------------------------------------------------------- |
| Launch reference  | One request to start something. Use it to look up a lost reply   |
| Session ID        | A record on this daemon                                          |
| Conversation ID   | A conversation in Claude Code or Codex. Use it to resume or fork |
| Branch and commit | The files that the provider sees                                 |

They live for different lengths of time, so do not use one in place of another.

## Where things are

| Part                            | Code                                                                                                               |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| HTTP routes and the route table | [`server.ts`](../../packages/daemon/src/api/server.ts), [`routes.ts`](../../packages/daemon/src/api/routes.ts)     |
| Sessions, billing and worktrees | [`sessionManager.ts`](../../packages/daemon/src/sessions/sessionManager.ts)                                        |
| Terminals                       | [`tmuxSession.ts`](../../packages/daemon/src/sessions/tmuxSession.ts)                                              |
| Startup recovery                | [`sessionRecovery.ts`](../../packages/daemon/src/sessions/sessionRecovery.ts)                                      |
| Providers                       | [`registry.ts`](../../packages/daemon/src/providers/registry.ts)                                                   |
| Claude Code hooks               | [`hooks.ts`](../../packages/daemon/src/api/hooks.ts), [forwarder](../../packages/cli/src/commands/hook-forward.md) |
| Policies                        | [POLICY_ENGINE.md](../../packages/daemon/src/sessions/POLICY_ENGINE.md)                                            |
| Transcripts                     | [TRANSCRIPT_TAILING.md](../../packages/daemon/src/sessions/TRANSCRIPT_TAILING.md)                                  |
| Workflows                       | [Workflow engine](../../packages/daemon/src/workflows/README.md)                                                   |
| Database                        | [Database](../../packages/daemon/src/db/README.md)                                                                 |
| WebSocket                       | [WEBSOCKET.md](../../packages/daemon/src/api/WEBSOCKET.md), [input order and limits](../features/terminal-flow.md) |

## What can fail, and what the code does

| What happens                                             | What the code does                                                                        | What it cannot do                                          |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| The tmux server exits while a session starts             | Retries only the empty placeholder. The provider command runs once                        | Save tmux and SQLite in one step, so startup compares both |
| tmux does not answer at startup                          | Keeps the saved state and shows **Recheck terminals**                                     | Know whether the terminal is alive                         |
| A browser misses screens                                 | Sends the latest screens again by sequence number                                         | Bring back output that was never on a sent screen          |
| The transcript ends in the middle of a line              | Keeps the bytes until the line is complete, and saves events, usage and position together | Notice a file that was rewritten and also grew             |
| A permission question opens while a prompt is being sent | Holds back Enter and says whether the text was typed                                      | Take back text that is already in the terminal             |
| A fork gets a new conversation                           | Accepts the new ID only from its own `SessionStart` hook                                  | Find the ID of a Codex fork                                |
| A workflow is canceled                                   | Stops the waits and the sessions of unfinished steps                                      | Undo what a provider already did                           |

An event listener in the daemon cannot take an event away from another one. SQLite has the copy that survives a restart.

Before you change recovery, run the [terminal tests](../../scripts/README.md#terminal-recovery).
