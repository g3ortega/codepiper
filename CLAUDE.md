# Working on CodePiper

Read [AGENTS.md](AGENTS.md) and the scoped instructions for the files you change. Use [the checkout guide](README.md#install-from-source-development-checkout) to run CodePiper and [the architecture notes](docs/architecture/overview.md) to follow a request.

## Find the owner

| Change                                           | Start here                                                                                                                                                               |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| CLI flags, dispatch and help                     | [CLI entry point](packages/cli/src/main.ts), [command tests](packages/cli/TESTING.md)                                                                                    |
| Socket, HTTP and WebSocket routing               | [Server](packages/daemon/src/api/server.ts), [API contract](docs/api/README.md)                                                                                          |
| Launch, resume, stop and serialized prompt input | [Session manager](packages/daemon/src/sessions/sessionManager.ts), [recovery](packages/daemon/src/sessions/sessionRecovery.ts)                                           |
| Provider capabilities and argv                   | [Registry](packages/daemon/src/providers/registry.ts), [launch model](packages/core/src/launchModel.ts)                                                                  |
| Claude tool requests                             | [Hooks](packages/daemon/src/api/hooks.ts), [permission decisions](packages/daemon/src/sessions/POLICY_ENGINE.md), [forwarder](packages/cli/src/commands/hook-forward.md) |
| Transcript reads and restarts                    | [Tailer](packages/daemon/src/sessions/TRANSCRIPT_TAILING.md), [schema](packages/daemon/src/db/schema.sql), [migrations](packages/daemon/src/db/db.ts)                    |
| Usage and costs                                  | [Usage rows](packages/daemon/src/db/usageRequests.ts), [pricing](packages/daemon/src/config/pricing.ts), [analytics](packages/daemon/src/api/analyticsRoutes.ts)         |
| Workflow evaluation                              | [Workflow engine](packages/daemon/src/workflows/README.md), [step syntax](packages/daemon/src/workflows/WORKFLOW_DSL.md)                                                 |
| Session list, editor and terminal                | [Sessions](packages/web/src/pages/SessionsPage.tsx), [editing](docs/features/editing.md), [terminal input](docs/features/terminal-flow.md)                               |

## Avoid losing someone’s work

- Use a disposable home, database, socket and tmux server in tests. A daemon can clean up old history on startup. Run `bun run cli retention` first when using an existing database.
- Check the original launch reference after an uncertain response. Sending the request again can create a second process. Keep a reserved directory and its original commit together during recovery.
- A provider ID, a CodePiper session ID and a launch UUID have different lifetimes. Use an observed provider conversation ID for resume. A fork must establish its own identity.
- Serialize a prompt and its Enter key together. Preserve bracketed paste and xterm line endings. Resize a detached window with `resize-window`. Tmux constrains a pane to the size of its window.
- Send explicit Claude permission decisions through the hook. Menu numbers vary by prompt. Keep `ask` silent and let Claude display its prompt. A tool that Claude runs without asking never reaches this hook.
- For Codex and OpenCode, an explicit `ask` or `deny` rule blocks CodePiper input. The default `ask` allows input when no rule matches. Native tool requests remain inside each CLI.
- Treat the model requested at launch and the model reported by the transcript as separate values. Never submit a slash command to change an occupied prompt.
- Store complete transcript events and checkpoints together. Count a provider message once even when its tools generate several lines. Keep original events available to history.

## Verify the change

Run the focused test beside the changed module and then `bun run check`. Use the [terminal, model, retention and parallel fixtures](scripts/README.md) for lifecycle changes. For browser changes run `bun run test:web`. For the installed CLI or daemon, build the web assets and run `bun run pack:smoke:full` from the root.

The dashboard lives in `packages/web`. The public site lives in `packages/site`. For a new guide, add an MDX file under `src/content/docs` and update [the sidebar](packages/site/src/layouts/DocsLayout.astro). Check links in the built site. Run `bun run check:site`, `bun run build:site` and `bun run --cwd packages/site test:e2e`.

Keep design notes under `.explorations/<topic>/EXPLORATION.md` and move settled behavior to the [documentation](docs/README.md). Use [the release checklist](docs/operations/release-checklist.md) to distinguish local development features from published behavior.
