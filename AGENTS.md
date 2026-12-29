# AGENTS.md

Rules for coding agents in this repository. Also follow the `AGENTS.md` nearest to the files you change:

- `packages/daemon/src/sessions/AGENTS.md`
- `packages/daemon/src/api/AGENTS.md`
- `packages/cli/src/commands/AGENTS.md`

## Before you start

1. Read [How CodePiper works](docs/architecture/overview.md) for the code, and [CLAUDE.md](CLAUDE.md) for where to start and what can lose someone's work.
2. Run `git status --short`. Do not revert changes that are not yours.
3. For research or a design with several options, write `.explorations/<topic>/EXPLORATION.md`: the problem, the evidence, the options and the choice.

When two goals conflict, this is the order: no leaked secrets, sessions that survive, a stable API and CLI, old behavior that still works, simple code.

## Rules that every change must keep

- Never log secrets: `ANTHROPIC_API_KEY`, hook secrets, decrypted environment variables or sign-in secrets.
- A session with `subscription` billing never receives the API key.
- `POST /hooks/claude` always needs `X-CodePiper-Secret` and validates its body.
- Permission answers are `allow`, `deny` or `ask`. `hook-forward` also reads the older `allow: true` and `allow: false`.
- Codex and OpenCode input passes the policies on every route: HTTP `send` and `keys`, and WebSocket input, keys and pastes.
- Stop, kill, a normal exit and recovery after a restart all clean up the session.
- Database queries use parameters. Foreign keys stay on, and old databases still open.
- Status codes and validation change only on purpose. Add fields to API replies, do not change them.
- `hook-forward` prints nothing except a permission answer, because Claude Code can add hook output to the conversation.
- Resize a detached session with `tmux resize-window`, not `resize-pane`.
- Keep the line endings that xterm.js needs.

Review changes in these places with extra care: `packages/daemon/src/sessions`, `auth`, `db`, `api/hooks.ts`, and `packages/cli/src/commands/hook-forward.ts`.

## Make a change

1. Reproduce the problem, or point to the code that causes it.
2. Fix the cause with the smallest change, and add a test.
3. Run the tests beside the code, then `bun run check` for a broad or risky change.
4. Update the documentation, and say what you did not check.

| Change                          | Test                                                                                                                 |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Sessions, policies, transcripts | `bun test packages/daemon/src/sessions`                                                                              |
| Routes, hooks, WebSocket        | `bun test packages/daemon/src/api`                                                                                   |
| Sign-in                         | `bun test packages/daemon/src/auth`                                                                                  |
| Database                        | `bun test packages/daemon/src/db`                                                                                    |
| CLI                             | `bun test packages/cli/src/commands`                                                                                 |
| Dashboard                       | `bun run --cwd packages/web lint` and `bun run build:web`                                                            |
| Launch, recovery, many sessions | The [terminal tests](scripts/README.md#terminal-recovery). `bun run test:session-load` runs twelve terminals at once |

## Documentation

- `README.md`: what CodePiper does and how to start it.
- `packages/site/src/content/docs`: the user guide, with the CLI and API references.
- `docs/`: details that the guide leaves out.

Write each fact in one of them and link to it. Check commands, options, routes and defaults against the code. Use short, plain sentences.
