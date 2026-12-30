# Check CodePiper

Run commands from the repository root with the [development prerequisites](../README.md#prerequisites). Start with `bun run check` for formatting, lint, type checks and Bun tests. The terminal fixtures create a temporary home, database, daemon socket and tmux server. They leave the normal daemon alone.

## Terminal recovery

`bun run test:integration` runs the terminal, models, retention and onboarding scenarios, builds the dashboard, then runs the dashboard and parallel scenarios. To isolate a failure, run one scenario.

| Command                         | What must still be true                                                                                                                                   |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run test:terminal-smoke`   | Six shell fixtures keep their PIDs and answer through two restarts. A permission question blocks composed input while explicit keys still reach the pane. |
| `bun run test:models-smoke`     | The requested model reaches the right process. Kept history survives a restart. Rejecting a model change leaves the unsent draft alone.                   |
| `bun run test:retention-smoke`  | The preview matches three launches. Busy ports and an interrupted deletion leave the old history intact.                                                  |
| `bun run test:onboarding-smoke` | A first sign-in requires MFA enrollment. The bootstrap flow uses a disposable home.                                                                       |
| `bun run test:parallel-smoke`   | Four worktrees keep a common base, including after a crash. Reports, patch limits and cleanup match the files on disk.                                    |
| `bun run test:dashboard-smoke`  | Chromium can sign in, recover a lost launch response and reopen a conversation without selecting the parent of a fork. Build the web package first.       |
| `bun run test:session-load`     | Twelve terminals process eight concurrent submissions each. Each shell confirms its own set of messages, with no missing or duplicate replies.            |

Use `--slow-checkout` with the dashboard or parallel smoke to exercise a checkout that outlives the initiating request. [The CLI process tests](../test/session-screen.test.ts) cover shorter screens, a lost connection to a terminal and input refused by the daemon.

## Installed provider checks

These checks use real provider executables in disposable homes. They require no credentials.

- `bun run test:claude-offline` runs the [Claude fixture](tests/claude-offline.ts) with a loopback model stand-in, an isolated home and manual permission mode. It checks allow, deny and a manual answer. With `--idle`, it leaves the question open until the permission alert arrives, answers it, then checks that the later idle prompt adds no second alert for the completed turn. The fixture checks a specific CLI interaction. A changed provider menu can require a new fixture.
- `bun run test:codex-offline` and `bun run test:opencode-offline` need macOS, `/usr/bin/sandbox-exec` and the respective standalone binary on PATH. Each types a draft, restarts CodePiper and adds text to the same pane without pressing Enter. Codex runs with `--no-daemon`, a test provider and outbound IP connections blocked. OpenCode needs `--standalone` and loopback access to its local server.

## Browser checks

```sh
bun run build:web
bun run --cwd packages/web test:e2e
(
  set -e
  unset PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  bun run --cwd packages/web test:e2e --browser=firefox
  bun run --cwd packages/web test:e2e --browser=webkit
)
```

Install the browsers paired with the checkout’s Playwright version. The dashboard preview uses loopback port 4173. Set `CODEPIPER_E2E_PORT` for a different port. The browser tests simulate the HTTP and WebSocket responses, clipboard and phone viewport. The dashboard smoke above also exercises a real daemon.

For the public site, run `bun run --cwd packages/site test`, `bun run check:site`, `bun run build:site` and `bun run --cwd packages/site test:e2e`.

To inspect the logos on a phone, set `CODEPIPER_SMOKE_SCREENSHOTS` to an absolute directory before running the site browser tests or the dashboard smoke test. The site saves the first screen and the provider table. The dashboard saves the session picker and the steps through a parallel run.

## Packaging

1. Build the dashboard. `bun run pack:check:fast` checks the file list, size and compressed assets.
2. `bun run pack:smoke:fast` installs the archive outside the checkout. `bun run pack:smoke:parallel` adds Git and tmux checks.
3. `bun run pack:smoke:full --out-dir /absolute/new/path` adds the installed dashboard in Chromium. It needs npm registry access. The tests exercise installation with lifecycle scripts enabled and disabled. The dashboard has five minutes to finish and close its private daemon. An interrupted run keeps no archive.
4. Follow the [release checklist](../docs/operations/release-checklist.md) for the exact artifact. A local smoke does not publish the package.

## WebSocket measurements

`bun run bench:ws-transport` compares full screens with [patches](bench/ws-transport-bench.ts) on three generated workloads. To measure a recording, pass a JSON file that holds an array of captured screens. Run it on an idle machine.

## Inspect a tmux server

The old `bash scripts/utils/cleanup-zombie-sessions.sh` command now lists live and exited panes. A matching name alone cannot tell you which daemon owns a session. Check `codepiper sessions` on the right socket and use `codepiper stop ID` for an identified session.
