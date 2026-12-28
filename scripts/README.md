# Scripts Directory

This directory contains test scripts and utilities for the CodePiper project.

## Structure

- **tests/** - Test scripts for validation and verification
- **utils/** - Utility scripts for maintenance and operations
- **bench/** - Benchmark scripts for transport and performance experiments

## Test Scripts

### Validation Tests

- `critical-analysis.ts` - Comprehensive critical path testing
- `input-validation.ts` - API input validation tests
- `session-cleanup.ts` - Database cleanup verification
- `stress-test.ts` - Stress testing and resource leak detection

### Integration Tests

- `bun run test:integration` runs the terminal, retention and onboarding checks, builds the dashboard, then runs the dashboard and parallel checks. Install Playwright Chromium or set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`. Use `bun run test:web` for the separate fixture-based Chromium suite.
- `bun run test:parallel-smoke` exercises four provider stand-ins and four independent worktree cleanup cases. It kills the disposable daemon while all four panes are live, restarts with its stale PID file in place and checks the pane identities. A second, clean restart verifies the saved comparison after the sessions have stopped. Git and tmux must be on PATH. The test checks a fixed base, independent processes, exact file contents, no automatic Enter, a native patch, ZIP contents and refusal to overwrite an existing report.
- `bun run pack:smoke:fast` uses the existing dashboard build. An offline npm publish dry run checks the name, version and SHA-512 integrity. Two temporary global prefixes then install the same tarball with default settings and with `--ignore-scripts`. Both must report the expected CLI version and load the daemon. Place `TMPDIR` outside any workspace so a missing dependency cannot resolve to a local checkout.
- `bun run pack:smoke:parallel` requires an up-to-date `bun run build:web`, npm registry access, Git and tmux. It runs the two installation checks above and exercises parallel work with the CLI and daemon installed with scripts disabled.
- `bun run pack:smoke:full` repeats the installed CLI and parallel checks, then exercises the installed daemon and dashboard in Chromium. Only the Playwright test driver and the fixtures run from source. Use `bun run pack:smoke:full --out-dir ../verified-package` to retain the tested archive in a new directory. A failed run or an existing destination will not replace an artifact.

- `bun run test:terminal-smoke` starts six local shell fixtures in real tmux sessions and checks recovery through two daemon restarts. It uses a private socket, home and database. No provider account is needed.
- `bun run test:opencode-offline` checks an actual OpenCode terminal on macOS. See [terminal recovery](#terminal-recovery).
- `bun run test:onboarding-smoke` exercises first-run onboarding against a separate loopback daemon. The temporary test home is removed on exit.
- `bun run test:dashboard-smoke` opens the production dashboard in Chromium against a disposable daemon and database. Build the dashboard first. It completes first-run MFA, starts a shell stand-in in a private tmux server, reloads tags and a policy, filters the session list, stops the session and checks metrics. It also verifies the compressed entrypoint, launches two independent worktrees, compares a committed and a working change, downloads a ZIP, switches sessions and checks that stale feedback cannot be copied. After a reload it types and pastes into a real terminal, checks paste and Enter acknowledgement order and verifies that the sibling pane received nothing. A second authenticated tab pastes each saved reference at **Sessions → Find launch**. It opens the exact session or parallel comparison without another launch request or a new reminder. The original tab keeps its pending reference. Clipboard writes stay in an isolated page. It uses the browser installed by Playwright or `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`.

- `e2e-claude-code.ts` - End-to-end Claude Code integration test
- `e2e.ts` - General end-to-end test
- `sqlite-eventbus-integration.ts` - SQLite EventBus integration test
- `onboarding-smoke.ts` - From-scratch auth onboarding smoke (bootstrap password -> login -> MFA setup -> MFA verify)

### Recovery checks

The browser exercise in [session-recovery-smoke.mjs](../packages/web/e2e/session-recovery-smoke.mjs) drops a successful HTTP response. After reload it checks the matched session, the unchanged process ID and a separate duplicate request. It also forks a shell fixture, refuses the parent and starts a new session with an explicitly chosen child ID. The fixture accepts only the expected arguments. The comparison exercise verifies two Git registrations, including their branches and HEADs, and checks the original worktree statuses after inspection.

The shell fixture also exercises `send --draft`, rejects a misspelled flag and a multiline draft, then verifies a Unicode bullet and literal flag names. The receiver must acknowledge its first line exactly once, with a separately sent suffix. The daemon starts via `-s` with a different environment default to test path selection.

The CLI exercise sends a launch reference with one of six sessions, reads its status after restart and reuses the reference in a duplicate request. Lookup must identify the original session and the second start must fail without creating another pane.

The six-terminal smoke test simulates a permission prompt and an input prompt by setting the two statuses in the disposable database while the daemon is down. The first restart checks adoption before a session read. During the second, a wrapper refuses tmux inventory and presence checks. The fixture requires the health endpoint to report uncertainty, preserves the saved statuses and verifies the original PIDs after access returns. Three rounds produce 18 acknowledgements from the same shells. The full tarball check repeats this with the installed daemon.

The parallel and dashboard checks simulate failed worktree creation, including a case where Git already wrote the checkout. The dashboard test compares the retained file after a reload and reopens a run where all attempts failed. It also drops a real response, reloads and matches the launch reference among two identically named runs. An explicit duplicate must return the original run ID with HTTP 409. The CLI test verifies the same reference after a daemon crash. Add `--slow-checkout` to each smoke command to insert 15 seconds of silence into the mixed launch. This exercises the extended timeout on the real Unix socket and HTTP listeners.

```sh
bun run build:web
bun run test:parallel-smoke --slow-checkout
bun run test:dashboard-smoke --slow-checkout
```

## Benchmark Scripts

- `bench/ws-transport-bench.ts` - Compares WebSocket full-frame, patch, and binary transport modes, plus runtime-comparable latency probes (`key->echo`, `scroll->paint`, `reconnect->resync`)
  - Optional `--bun-pty-prototype` runs an experimental Bun-native PTY throughput probe (non-default, benchmark-only).

## Utility Scripts

- `cleanup-zombie-sessions.sh` - Manual cleanup of zombie tmux sessions
- `E2E_PERMISSION_TEST.sh` - Permission testing script

## Release and Packaging Scripts

- `check-packaging.mjs` - Tarball allowlist, size guard and byte comparison of all compressed assets (`bun run pack:check`, `bun run pack:check:fast`)
- `pack-runtime-smoke.mjs` - Isolated npm tarball install + CLI runtime smoke (`bun run pack:smoke`, `bun run pack:smoke:fast`) (requires npm registry connectivity)
- `release-smoke.sh` - Full release preflight (format/lint/type/test/security/build/pack checks)
  - `test:onboarding-smoke` is optional and only runs when `RUN_ONBOARDING_SMOKE=1`.

## Running Tests

```bash
# From project root
bun run scripts/tests/critical-analysis.ts
bun run scripts/tests/stress-test.ts
bun run scripts/tests/input-validation.ts

# All tests
bun run scripts/tests/critical-analysis.ts && \
bun run scripts/tests/stress-test.ts && \
bun run scripts/tests/input-validation.ts && \
bun run scripts/tests/session-cleanup.ts

# Transport benchmark
bun run bench:ws-transport

# Include runtime telemetry snapshot correlation (single snapshot or full
# `window.__codepiperTerminalTransportTelemetry` JSON export)
bun run bench:ws-transport -- --runtime-telemetry ./tmp/terminal-telemetry.json

# Emit machine-readable JSON summary
bun run bench:ws-transport -- --json

# Persist a versioned benchmark artifact with git metadata
bun run bench:ws-transport:artifact

# Persist artifact to a custom directory/label
bun run bench:ws-transport -- --artifact-dir ./benchmarks/ws-transport --artifact-label nightly

# Include experimental Bun PTY prototype probe
bun run bench:ws-transport:bun-pty-prototype
```

## Utility Usage

```bash
# Cleanup zombie sessions
bash scripts/utils/cleanup-zombie-sessions.sh

# Permission test
bash scripts/utils/E2E_PERMISSION_TEST.sh
```

## Terminal recovery

Use `bun run test:terminal-smoke` for the portable check. Every provider executable in that run is an isolated shell fixture. Each reply must include the pane PID and a counter that survives the daemon restart.

Use `bun run test:retention-smoke` to start and stop the daemon three times with a disposable database. The fixture seeds 36-hour-old sessions, linked events and workflow steps. It compares `codepiper retention --json` with each launch and verifies that a misspelled command or flag leaves the database unchanged and the daemon stopped. Before the final launch, the fixture separately occupies the WebSocket and HTTP ports, then interrupts a deletion. It checks that the failed attempts leave the sessions, events and workflow links available for a retry. The full package test repeats this check after installing with lifecycle scripts disabled. The first two launches keep everything with cleanup disabled and then a 48-hour cutoff. The last launch uses the 24-hour default. Only the completed workflow loses its old session, while the two active workflows keep their events and links.

Use `bun run test:opencode-offline` on macOS for a separate, opt-in integration check with the native OpenCode executable. This command was exercised with OpenCode 2.3.0 and 2.6.7 on tmux 3.8a. It needs `/usr/bin/sandbox-exec`, a directly executable native binary on `PATH` and free space for a temporary copy. An npm shim is insufficient. The test exits if its prerequisites are missing.

The optional check starts a private tmux server and a CodePiper daemon with temporary storage. It copies the provider into that directory and runs it with an empty environment apart from explicit paths and terminal settings. The macOS sandbox blocks access to `/Users` for the provider and limits outgoing IP connections to localhost so the CLI can reach its private server. These restrictions apply to the test fixture only.

It waits for the English input prompt, types `checkpoint` with the CLI’s `send --draft`, stops the daemon while preserving the pane, restarts and appends ` kept`. Both the resulting draft and the pane PID must match. It sends no Enter key and checks that no pane remains after stopping the session. No provider authentication, inference, billing or model behavior is exercised. If a new release changes the welcome screen, verify the prompt before updating the readiness assertion.

Run `bun run --cwd packages/web test:e2e` after building the dashboard. The fixture preview listens on loopback port 4173. Set `CODEPIPER_E2E_PORT` to a free port if the default is busy. Playwright refuses to reuse an existing server. Run one preview per checkout. For concurrent runs, use separate copies and ports.

The dashboard fixtures also run in Firefox and WebKit. Use the browser versions paired with the checkout’s Playwright package. Run from the repository root with the same dashboard build. The Chrome executable override must be unset for these engines.

```sh
(
  set -e
  unset PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  bun run --cwd packages/web test:e2e --browser=firefox
  bun run --cwd packages/web test:e2e --browser=webkit
)
```

These tests use local HTTP and WebSocket fixtures, a page-local clipboard and emulated viewport sizes. One test enables real service workers and supplies the API fixture inside the page. It verifies that a paused review survives two worker activations until the operator reloads the tab. The installed-package smoke test uses a real daemon, Git and tmux in Chromium.
