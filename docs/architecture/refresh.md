# Development review

The daemon owns live processes. SQLite holds the history that should survive a crash. The browser displays snapshots that it can discard and reconstruct. Each layer has a different recovery contract. Keeping those contracts separate is the most important decision in this revision.

## Trace one session

```mermaid
sequenceDiagram
    participant U as CLI or dashboard
    participant D as Daemon
    participant T as tmux
    participant S as SQLite
    U->>D: Create session with provider and working directory
    D->>D: Validate capabilities, billing and environment
    D->>T: Reserve terminal, then launch one provider
    D->>S: Save session and launch metadata
    D-->>U: Session ID
    loop While viewing
        T-->>D: Captured terminal and exit state
        D-->>U: WebSocket snapshot with sequence number
    end
    opt Provider supplies a transcript
        D->>S: Commit parsed events, usage and accepted byte position
        D-->>U: Notify subscribers after commit
    end
    U->>D: Reconnect after daemon restart
    D->>T: Reconcile live sessions
    D->>S: Reopen saved session and transcript checkpoint
    D-->>U: Current state and available history
```

The [registry](../../packages/daemon/src/providers/registry.ts) defines launch commands, input channels and supported features. Check `GET /providers` for capabilities. The host still needs a compatible executable. [Run doctor](../../README.md#try-a-session) on that machine.

## Failure boundaries

| Observation                                                   | Decision                                                                                                                                                               | Remaining limit                                                                                                       |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| A tmux server can exit just as another session starts.        | Retry only a disposable reservation, then execute the provider once with `respawn-pane`. Await cleanup before invoking exit callbacks.                                 | Startup and the session insert span two resources. Reconciliation is still necessary.                                 |
| A browser can miss a frame while disconnected.                | Send a sequence with each snapshot. Use bounded replay and recover the current view when older frames are unavailable.                                                 | A screen snapshot cannot reconstruct provider tool events, raw output history or token usage.                         |
| An interrupted JSONL append can end inside a UTF-8 character. | Keep bytes until LF. Transactionally insert events, usage, accepted offset and a prefix digest. Drain once after writer exit.                                          | Large histories cost one prefix read on reopen. In-place rewrite plus growth can be indistinguishable from an append. |
| A second path announcement can race the first.                | Prepare the new reader first. On the same path, transfer responsibility at the existing checkpoint.                                                                    | A persistent storage failure at shutdown still requires a later replay.                                               |
| An execution is cancelled during a wait or retry.             | Signal work at the execution boundary, stop pending waits, mark interrupted steps and clean up late arrivals.                                                          | Cleanup has a time limit. Completed external actions require application-specific compensation.                       |
| A provider lacks structured metadata.                         | Hide unsupported controls, validate requests on the daemon and keep unavailable usage distinct from zero.                                                              | The OpenCode integration is interactive. Provider-level permission handling and chat history stay in its terminal.    |
| A saved name or tag is changed while another browser is open. | Store tags separately by session ID, publish an update and recompute filters before pagination.                                                                        | Tag replacement is a full-list operation. Concurrent editors should refresh before saving.                            |
| A slow editor delays the dashboard.                           | Dynamically load the local Monaco implementation, JSON services and supported grammars when editing or comparing a diff. Fall back to plain text for workflow editing. | The optional editor remains a large download. Measure a cold open separately from first paint.                        |

## Parallel work and delivery

A [parallel launch](../features/parallel-sessions.md) resolves a commit and saves the ordered positions in SQLite before asking Git for worktrees. A new session fills one position. Launch failure records no provider output. After a daemon restart, an unfinished reservation without a session is interrupted. Older runs with incomplete data keep unknown gaps. Retention removes history independently of files on disk.

For parallel launches, the client can choose a fresh reference before submitting. SQLite enforces one run per reference in the reservation transaction. A second request gets a conflict with the original run ID, even if its inputs differ. The browser can recover that run after a lost response or page reload. Only the reference appears in the pending URL. History retention bounds duplicate protection. [Single sessions](../api/session-launches.md) use a separate namespace, the same optional request header and a lookup by reference. A reservation contains just identifiers, a failure bit and a retention timestamp. The session row takes precedence over an unfinished callback. The pending browser reference lives in tab storage, separate from the in-memory review drafts.

A read of a retained checkout checks its canonical path, registration in the original repository, Git directory and planned branch. The daemon repeats these checks for a diff. A verified worktree can be compared after a failed launch without inventing a session or offering a terminal. A path that no longer matches is unavailable. Local files may still change between checks. The Git tab, provider resume and automatic cleanup of a clean single-session checkout also verify the managed directory against the source repository before use. The [read-only list](../api/retained-worktrees.md) deliberately cannot re-create expired session history.

On startup the daemon reconciles starting, running and waiting sessions with tmux. A registered session with no matching terminal becomes stopped only after tmux confirms absence. A failed status check keeps the last known state and the browser offers **Recheck terminals**. Matched terminals are eligible for adoption, and a transient attachment failure can be retried. Unregistered terminals produce a warning and stay alive. A shared tmux server may also hold another database’s sessions. Check `tmux list-sessions` and review those processes before launching more work.

The CLI and daemon validate startup arguments with the same parser. The [retention preview](../api/metrics-and-maintenance.md) reads a separate SQLite snapshot and uses the same selection queries as deletion. After binding the requested listeners and writing its PID, the daemon expires old records and backfills missing usage in one transaction. A busy port leaves history in place. Backfill reads retained assistant events through a Bun SQLite iterator and uses the same parser as the live transcript reader. This keeps usage on the day of the saved event.

The dashboard starts its live connection after sign-in. Session creation uses one timestamp in memory and SQLite so a reconnect can identify the same review. The [review store](../features/review.md) lives in the signed-in tab and keys drafts by session ID, creation time and directory. It keeps note anchors and saved marks. Review progress must be rechecked against the files before it can be used again.

The [terminal queue](../features/terminal-flow.md) orders complete operations per session. The browser holds keys behind a paste until its acknowledgement. On reconnect the client must reconcile the actual pane. Git review reads file versions separately from terminal state and checks those versions again before copying feedback.

The [npm package](../operations/release-checklist.md) ships TypeScript and the prebuilt dashboard. The CLI, daemon and provider use relative imports for siblings in that archive. This covers direct daemon startup and the hook forwarder as well as the CLI entry point. The TypeScript projects list their shared sources explicitly. Tests and browser builds can still use the development workspace links. The package installs without generating any.

The [package test](../../scripts/README.md) reads the selected archive’s integrity from an offline npm dry run, then installs the file twice outside the checkout. It rejects a temporary directory that could borrow the local core package. The install with scripts disabled runs the full terminal and dashboard checks. The manual npm job verifies the archive from the package job before passing that file to npm.

The build emits one gzip member for each qualifying hashed JavaScript or CSS file. Packaging decompresses every shipped variant and compares the bytes. npm can extract the identity and compressed representations in either order. The daemon uses the [gzip trailer](https://www.rfc-editor.org/rfc/rfc1952.html#section-2.3.1) and [Bun's CRC32](https://bun.com/docs/runtime/hashing) to detect mismatched source files. Sizes and modification times identify cached checks. The process keeps at most 64 checks, with an 8 MiB source limit for compression. Requests for larger files use the original. This check detects stale variants. Distribution integrity still depends on the actual package and its release checksum.

### Which conversation can be reopened?

A [Claude Code fork](https://code.claude.com/docs/en/cli-reference) gets an independent identity. The new session stores the requested parent separately. Older records with `mode: "fork"` can have the parent in `id`. Both formats require a new ID. CodePiper accepts a distinct UUID from an active Claude Code fork’s [SessionStart](https://code.claude.com/docs/en/hooks#sessionstart) event only on a resume with a known parent UUID and no conflicting working directory. A later event cannot replace a confirmed target. Ordinary Codex sessions can use the configured session banner. A fork cannot use terminal text to select its child. Without a confirmed ID, the user chooses a provider conversation explicitly.

Explicit stop and kill requests for the same terminal share one outcome. A failed tmux kill requires confirmation that the exact session is gone. An unavailable probe leaves the handle and checkout in place. A daemon that has yet to adopt the terminal must verify its identity first.

## What to test before extending this

- [Session runtime](../../scripts/tests/terminal-lifecycle-smoke.ts) runs a real daemon and tmux with six local shell stand-ins. Send text to each, seed the two persisted waiting states, restart normally, then restart while the fixture refuses tmux checks. Restore access and issue a list and detail read together. Compare the PIDs, waiting states, original timestamps and shell counters before stopping every session. The fixture verifies lifecycle and isolation. It cannot verify a signed-in model, provider updates or billing.
- [OpenCode offline check](../../scripts/README.md#terminal-recovery) is an optional macOS exercise with the actual terminal and a private server. Verify that the same pane and its unsent draft survive a daemon restart.
- [Transcript ingestion](../../packages/daemon/src/sessions/TRANSCRIPT_TAILING.md) includes process interruption on both sides of a commit. Its promise is about the database. Reconnect clients must refresh the durable view.
- [Provider-specific behavior](../features/provider-capability-matrix.md) is intentionally asymmetric. Check both entry points when adding a feature. Terminal input uses both HTTP and WebSocket routes. An interactive provider does not automatically support workflow waits.
- [Session tags](../features/session-library.md) use an additive table. The existing numeric transcript offset can still be read from an older database. Test migrations on a copy before opening an older database with a newer daemon.
- [Retention](../api/metrics-and-maintenance.md) is independent of export and monitoring. Both startup and periodic cleanup protect active workflows. The interval defaults off, but startup still applies the 24-hour cutoff. Use `CODEPIPER_RETENTION_HOURS=0` on each launch to preserve session history and an isolated data directory for testing.

```sh
bun run check
bun run test:terminal-smoke
bun run test:parallel-smoke
bun run test:retention-smoke
bun run test:onboarding-smoke
bun run test:web
bun run test:dashboard-smoke
bun run --cwd packages/site test
bun run check:site
bun run build:site
bun run --cwd packages/site test:e2e
bun run pack:check:fast
bun run pack:smoke:full
```

Install Chromium for Playwright first, or set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to a local Chromium executable. Run the fast packaging checks only after building the dashboard. The smoke install uses a temporary prefix and serves assets from the installed package. Use `--out-dir` with a new directory to keep the tested tarball.

## Next engineering decisions

1. Collect feedback on reconnect clarity before replacing the tmux transport. Measure idle process count, terminal staleness under load and memory per live client. The placeholder change addresses a launch race. It does not establish production capacity.
2. If large transcript startup times affect other sessions, process ingestion in bounded turns. Retain a single writer per session, the durable checkpoint and a clear rule for a stop that arrives during catch-up.
3. A structured OpenCode adapter would require durable provider identifiers, explicit feature negotiation and a new suite against the provider's actual service. Keep this separate from the standalone terminal contract.
4. Before exposing long-running multi-user work, revisit process ownership, isolation and retention. This checkout assumes one operating-system user. The input preflight and a local session directory do not create an operating-system sandbox.
