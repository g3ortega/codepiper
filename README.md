<p align="center">
  <img src="https://raw.githubusercontent.com/g3ortega/codepiper/main/assets/logo/logo-transparent.png" alt="CodePiper" width="480" />
</p>

<p align="center">
  <strong>Run and manage multiple AI coding sessions from a single control plane</strong><br/>
  CLI + Web dashboard &middot; Permission policies &middot; Workflow orchestration &middot; Analytics
</p>

---

# CodePiper

CodePiper keeps coding-agent terminals running on one machine. Start a session from the CLI, watch its output in the dashboard and reconnect after a daemon restart. Each session gets its own tmux terminal.

**This checkout is an unreleased development build.** The published 0.2.1 package runs Claude Code and Codex. To try the OpenCode terminal, transcript fixes and dashboard changes, [run this checkout from source](#install-from-source-development-checkout). Use `codepiper --version` on this build and `GET /version` on the daemon to identify which you are running.

## Try a session

From the checkout, with Bun 1.5, Node 24, tmux and the provider installed on this machine, run the following commands.

```sh
bun install --frozen-lockfile
bun run build:web
bun run cli retention
CODEPIPER_RETENTION_HOURS=0 bun run cli daemon --web
```

In another terminal in the same checkout, point the last command at a project you want to work on.

```sh
bun run cli doctor
bun run cli providers
bun run cli start -p opencode -d /path/to/project
```

Open `http://127.0.0.1:3000` for the dashboard. Complete first-run sign-in and MFA, select the new session, then add a tag in **Sessions**. Close the browser and reopen it to return to the running terminal. For OpenCode, choose a model and provide any required approvals in the terminal itself.

If you start in the browser, [choose a tool](docs/features/session-launch.md) on the empty dashboard. CodePiper looks for its command and tmux on the machine running the daemon. The provider can still ask you to sign in. Use **Recheck** on the dashboard or **Check providers again** in the launch form after installing a missing command.

If the reply disappears, select **Check Sessions**. The dashboard looks up that exact attempt after a reload, even when two terminals use the same directory. **Open matched session** takes you to the existing result. The [CLI equivalent](docs/features/session-launch.md#if-a-launch-stalls) uses the same reference with `start --launch-id` and `sessions --launch-id`. A new click in a different tab can create another session.

Moving to another tab or device? Select **Copy reference**. Sign in to the same daemon, open **Sessions → Find launch**, paste the reference and select **Check reference**. This checks both single sessions and parallel runs. You decide which result to open.

**Returning after a break?** Run `bun run cli retention` in this checkout before you start the daemon. The preview reads the local database without migrating it. By default, startup removes stopped and crashed sessions older than 24 hours, including their history, unless an unfinished workflow still needs them. Use `CODEPIPER_RETENTION_HOURS=0` on every launch to keep all saved sessions. [Check the counts on a copy](docs/api/metrics-and-maintenance.md#keep-history-during-an-upgrade) before changing a service. Use a separate account or test machine for a disposable demo.

## Compare two approaches

With the development daemon running, choose **Parallel sessions** or start a run from the checkout.

```sh
bun run cli parallel start -d /path/to/project -p codex -p opencode --label "Rounding rules"
bun run cli parallel list
```

Each terminal starts in its own Git worktree at the same commit. Check trust prompts and enter a task separately in each terminal. Use **⌘ K** or **Ctrl K** outside the terminal to jump to sessions that need attention. Refresh the comparison to see shared paths and compare a tracked file between candidates. Review a branch, select lines and preview a batch of feedback before copying it to your clipboard.

If you switch projects mid-review, return through **Reviews in progress** on the dashboard. Notes and a paused draft stay in this signed-in tab until reload, sign-out, deletion or discard. The Git view checks their file versions again before copying.

**Recent runs** reopens a comparison, including stopped and failed attempts. If a reply is lost, **Check run history** looks up the exact [launch reference](docs/features/parallel-sessions.md#find-a-launch-after-losing-the-reply). Inspect retained checkouts before retrying. **Reuse setup** fills out a new form with the exact starting commit. It leaves the old work in place.

Stopping a parallel terminal keeps its checkout. The comparison depends on retained history, which can expire. Use **Find checkouts** in Parallel sessions to inspect the source repository’s [registered worktrees](docs/api/retained-worktrees.md), including after expiry. The optional report ZIP contains filenames and counts. Review it before sharing. For a disposable test with real Git, tmux, the CLI and daemon restarts, run `bun run test:parallel-smoke`. No model account is needed.

[Parallel sessions and cleanup](docs/features/parallel-sessions.md) · [Session switcher](docs/features/session-switcher.md) · [Git review](docs/features/review.md) · [Terminal input and reconnects](docs/features/terminal-flow.md)

## Verify the replay fix without a provider

```sh
bun test packages/daemon/src/sessions/transcriptCheckpoint.test.ts
```

The [tests](packages/daemon/src/sessions/transcriptCheckpoint.test.ts) write a partial multibyte record, restart at every possible cut, and check that the middle event survives. A separate process exits before or after committing a usage row. [How a checkpoint works](packages/daemon/src/sessions/TRANSCRIPT_TAILING.md) explains which failures are covered.

## Check terminal recovery

**Recover** reconnects to a live tmux process. **Resume** starts a provider with a known conversation ID. If a fork’s own ID is missing, **Resume by ID** asks for the child ID. CodePiper leaves the parent alone. See [what can be reopened](docs/features/session-launch.md#recover-or-resume).

`bun run test:terminal-smoke` starts six local shell fixtures in real tmux sessions, restarts the daemon twice and checks every pane after a simulated tmux outage. It needs no provider installation.

On macOS with a native OpenCode binary on `PATH` and `sandbox-exec` available, `bun run test:opencode-offline` opens the actual [standalone terminal](https://opencode.ai/docs/cli/) in a disposable home. It types a draft, restarts the daemon and appends to that draft in the same process. The test never presses Enter. [Test scope and requirements](scripts/README.md#terminal-recovery).

## System At A Glance

```text
User
 |- codepiper CLI -----------.
 |                           |
 '- Web Dashboard -----------+--> Daemon API --> Session Manager
                                                |- tmux runtime
                                                |- SQLite
                                                '- Provider Registry
                                                    |- Claude Code
                                                    |- Codex CLI
                                                    '- OpenCode
```

**Key capabilities:**

- **Multi-session control** — Start, stop, attach, send text, and send key sequences to any session
- **Permission policies** — Review tool permission requests from Claude Code and preflight terminal input sent to Codex and OpenCode
- **Web dashboard** — Real-time terminal, conversation view, token charts, workflow runner
- **Workflow orchestration** — Edit local YAML or JSON, save a copy, inspect steps and cancel active executions
- **Analytics** — Inspect available usage, model and cost estimates, then export a CSV with its reporting scope
- **Transcript tailing** — Commit complete Claude Code records, usage and restart offsets together
- **Session library** — [Search and tag](docs/features/session-library.md) live and saved sessions before pagination
- **Secure by default** — Unix socket, password + TOTP auth, encrypted env storage

## Why Teams Use CodePiper

- **Multi-device continuity** — Keep sessions running on one machine and continue monitoring/responding from another device via web dashboard.
- **Parallel execution** — Run implementation, review, and verification sessions concurrently.
- **Safer autonomy** — Apply explicit policy guardrails (`allow|deny|ask`) with auditable decision logs.
- **Provider unification** — Manage Claude Code, Codex and OpenCode terminals from one dashboard.
- **Recoverability** — Resume/recover sessions after interruptions instead of losing context.

### Common Use Cases

- **Parallel feature delivery** — one session writes code, another reviews diffs, another runs tests.
- **Multi-repo operations** — manage related services/repositories from one dashboard.
- **Long-running task monitoring** — receive completion signals without babysitting each terminal.
- **Secure AI workflows** — enforce policy boundaries while keeping a full decision audit trail.
- **Cross-device continuity** — start on desktop, check status/respond from laptop or mobile.

## Provider availability

| Capability                                      | Claude Code      | Codex              | OpenCode        |
| ----------------------------------------------- | ---------------- | ------------------ | --------------- |
| Terminal and recovery of a live tmux session    | Yes              | Yes                | Yes             |
| Control channel                                 | Native hooks     | Input preflight    | Input preflight |
| Provider resume or fork through CodePiper       | Yes              | Yes                | No              |
| Structured conversation, logs and token history | Yes              | No                 | No              |
| Model switching through CodePiper               | Yes              | No                 | No              |
| Workflow session steps                          | Yes, API billing | Yes, limited waits | No              |

OpenCode must support `opencode --standalone`. Use `/models` and `/sessions` in its terminal. The daemon checks inputs dispatched through its API. Direct tmux input and provider-internal tool calls do not pass through that preflight. See [the complete capability matrix](docs/features/provider-capability-matrix.md) and [provider integration guide](docs/features/provider-extensibility.md).

## Prerequisites

CodePiper needs Bun + tmux, and at least one provider CLI.

### Required (core runtime)

| Dependency | Minimum version | Install                                                                                |
| ---------- | --------------- | -------------------------------------------------------------------------------------- |
| **Bun**    | 1.5.0+          | [bun.sh](https://bun.sh) — `curl -fsSL https://bun.sh/install \| bash`                 |
| **tmux**   | 3.0+            | [tmux wiki](https://github.com/tmux/tmux/wiki/Installing) — macOS: `brew install tmux` |

### Required (choose provider CLI)

| Dependency      | Minimum version         | Install                                                                                                          |
| --------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Claude Code** | latest                  | [Claude Code install](https://code.claude.com/docs/en/installation) — `npm install -g @anthropic-ai/claude-code` |
| **Codex CLI**   | latest                  | [OpenAI Codex docs](https://developers.openai.com/codex)                                                         |
| **OpenCode**    | CLI with `--standalone` | [OpenCode CLI](https://opencode.ai/docs/cli/)                                                                    |

### Optional (feature-specific)

| Dependency                             | Needed for                                              |
| -------------------------------------- | ------------------------------------------------------- |
| **git**                                | Git panel/routes (`/git/*`), worktree automation        |
| **HTTPS origin + Web Push VAPID keys** | Remote/mobile push notifications                        |
| **Custom STT command binary**          | `/sessions/:id/terminal/transcribe` voice transcription |

**Platform:** Linux or macOS (Windows requires WSL).

Supported target matrix:

| OS    | Architectures  |
| ----- | -------------- |
| Linux | `x64`, `arm64` |
| macOS | `arm64`, `x64` |

Verify prerequisites are available:

```bash
bun --version     # should print 1.5.0 or higher
tmux -V           # should print tmux 3.x
claude -v         # should print the Claude Code version
codex --version   # optional: required only for codex provider sessions
opencode --help   # check --standalone for OpenCode sessions
git --version     # optional: required for Git features
```

Linux `tmux` quick installs:

```bash
# Debian/Ubuntu
sudo apt-get update && sudo apt-get install -y tmux

# Fedora/RHEL
sudo dnf install -y tmux

# Alpine
sudo apk add tmux
```

## Quick Start

### Install from npm (global)

The published 0.2.1 release has a lower Bun minimum and supports Claude Code and Codex. Use the development checkout for the newer workflows.

```bash
# 0. Prerequisites (required before installing CodePiper)
bun --version     # 1.3.5+ for npm 0.2.1, 1.5.0+ for this checkout
tmux -V           # 3.x

# 1. Install CodePiper globally from npm
npm i -g codepiper

# 2. Verify install and environment
codepiper doctor

# 3. Start daemon (CLI-only)
codepiper daemon

# 4. Or start daemon with web dashboard
codepiper daemon --web
```

`codepiper` is distributed as source TypeScript entrypoints and requires a local Bun runtime. Bun is not bundled inside the npm tarball.

If Bun is missing, you will typically see:

```bash
/usr/bin/env: bun: No such file or directory
```

Install Bun from [bun.sh](https://bun.sh) and rerun.

For deployment, troubleshooting, and FAQ, see:

- `docs/operations/production-deployment.md`
- `docs/operations/troubleshooting.md`
- `docs/operations/faq.md`
- `docs/operations/release-checklist.md` (maintainers)

### Install from source (development checkout)

For a first look without a global link, run `bun install --frozen-lockfile` in the checkout and then `bun ./bin/codepiper doctor`. Run `bun run build:web` before opening the dashboard. The following steps also make the command available outside the checkout.

```bash
# 1. Clone and install
cd /path/to/codepiper
bun install --frozen-lockfile

# 2. Link the CLI globally (makes `codepiper` available everywhere)
bun link

# 3. Verify prerequisites
codepiper doctor

# 4. Start the daemon (CLI-only)
codepiper daemon

# 5. In another terminal — start a session
codepiper start -p claude-code -d /path/to/repo
codepiper start -p codex -d /path/to/repo
codepiper start -p opencode -d /path/to/repo
codepiper sessions                    # list active sessions
codepiper attach <session-id>         # attach to terminal
tmux attach-session -t codepiper-<session-id> # direct local tmux attach
codepiper send <session-id> "hello"   # send a prompt
```

On first run the daemon creates `~/.codepiper/` with a SQLite database and encryption secrets. All files are created with owner-only permissions (`0o600`/`0o700`).

### Type a draft before pressing Enter

Check that `codepiper send --help` lists `--draft` before using it. Older clients can silently ignore unknown flags and press Enter.

```bash
codepiper send abc123def --draft -- "- revisar café --help"
```

The draft reaches the live terminal immediately. Review the line there. When ready, press Enter or run `codepiper keys abc123def enter` separately. Draft mode accepts one line of plain text and rejects images, control characters and line breaks before sending anything. Use `--` before a bullet or text that looks like a CLI option. Everything after it is literal text. Raw `--no-newline` only suppresses the extra Enter at the end. Embedded line breaks still reach the program.

For a custom daemon, set `CODEPIPER_SOCKET` in the shells you use for both commands. A `--socket` or `-s` path given before `--` takes priority. The default is `/tmp/codepiper.sock`. The daemon uses its bound socket for new provider callbacks. `codepiper daemon stop` uses the PID file under the current home directory and accepts no socket selector.

### New User Path (Web-First, Recommended)

```bash
# 1) Build web assets (one-time, or whenever web UI changes)
bun run build:web

# 2) Start daemon with web dashboard
codepiper daemon --web
# or custom port
codepiper daemon --web --port 3456
```

Then:

1. Open `http://127.0.0.1:3000` (or your custom port).
2. Complete onboarding:
   1. Sign in with the bootstrap password printed by the daemon on first web start.
   2. Set up and verify MFA (required before first sign-in).
3. Create your first session in **Sessions**.
4. Send a prompt from terminal/conversation view.

### First-Run Onboarding (Mandatory MFA)

Web onboarding is a strict two-step flow:

1. Daemon generates a secure bootstrap password once (printed on first `codepiper daemon --web` run).
   - Password is printed only on TTY startup (not in non-interactive service logs).
   - For headless/service deployments, rotate/generate from host CLI: `codepiper auth reset-password --generate`
2. After signing in with that password, complete TOTP MFA setup and verification.

Until MFA verification succeeds, the dashboard remains in onboarding mode and does not issue a normal authenticated session.

MFA disable/reset is CLI-only:

```bash
codepiper auth reset-mfa
```

Rotate password with a generated secure value:

```bash
codepiper auth reset-password --generate
```
If MFA is not enabled, this command forces MFA onboarding on the next sign-in.

### Direct Tmux Attach

Use this when you want to attach from your local terminal without going through CLI streaming:

```bash
tmux attach-session -t codepiper-<session-id>
```

Detach safely without stopping the session:

```bash
# in attached tmux client
# press Ctrl+B, then D

# or from another terminal
tmux detach-client -s codepiper-<session-id>
```

Avoid `exit`/`Ctrl+D` unless you intentionally want to stop that session process.

You can get the session ID from:

```bash
codepiper sessions
```

## Web Dashboard

The web dashboard is embedded in the daemon process. Start with `--web`:

```bash
# Build the web assets first (one-time)
bun run build:web

# Start daemon with web dashboard (port 3000)
codepiper daemon --web

# Or with a custom port
codepiper daemon --web --port 3456
```

Dashboard pages:

- **Dashboard** - Session overview, active count, total messages, tokens
- **Sessions** - List, create, stop sessions; attach to terminal or conversation view
- **Analytics** - Token usage over time, model distribution, cache hit rate, tool usage, estimated API cost
- **Workflows** - Create and run multi-session workflows
- **Policies** - Manage permission rules, policy sets, and audit log
- **Settings** - Workspaces, environment sets, daemon controls (session preservation, default policy fallback, SSH agent forwarding, Codex host-access profile, terminal feature toggles, restart)

Theme selection supports multiple built-in presets and applies to both dashboard UI and web terminal palette. Themes are config-driven from `packages/web/src/lib/themes/themePresets.ts` and documented in `docs/features/theme-system.md` for contributors.

Terminal interaction notes:

- Desktop: type directly in the terminal surface (keyboard passthrough is primary).
- Mobile/touch: input controls and key strip remain available for explicit entry.
- Scroll/history mode is entered by scrolling up and exits automatically at bottom.
- Status badge shows stream state (`live`, `history`, or `disconnected`).
- Cursor position/visibility are synchronized from tmux over WebSocket for provider-accurate prompt rendering.
- Desktop image context: use the floating paperclip to attach files, paste screenshots with Cmd/Ctrl+V, or use the floating clipboard button (when browser supports async clipboard read).
- Drag-and-drop image files onto terminal surface is supported on desktop.
- Image attachments support PNG/JPEG/GIF/WebP up to 10MB each, with queue safeguards (max 5 per add action, 12 pending).

Daemon settings include `codexHostAccessProfileEnabled` for users who need host-level Codex workflows (for example, GPG signing). When enabled, new Codex sessions launch with `--sandbox danger-full-access -a on-request`; defaults remain unchanged and existing sessions are unaffected.

Daemon settings also expose an experimental Codex app-server scaffold flag (`terminalFeatures.codexAppServerSpikeEnabled`). It is off by default and currently tracks enrollment metadata only; Codex runtime remains tmux CLI in this phase. This flag is intentionally enable/disable only (no canary) because CodePiper is designed for single-user self-hosted deployments where staged rollout percentages are not useful.

Notification/push caveats:

- System notifications and push require a secure context (`https://` or `localhost`).
- Browser push support varies by platform/browser; unsupported environments gracefully fall back to in-app notifications.
- On iOS/iPadOS Safari, web push generally requires a Home Screen installed web app.
- For remote/mobile push, the dashboard origin must be reachable over HTTPS from the target device/browser.
- For local-only deployments (`127.0.0.1`), push is limited to the same local browser context.

The dashboard uses React + Tailwind + shadcn/ui + Recharts, served as static assets from `packages/web/dist/`.

When installed from npm, published packages are expected to include prebuilt `packages/web/dist/` assets. When running from source checkout, build web assets yourself (`bun run build:web`) before `--web`.

## CLI Reference

```
codepiper <command> [options]
```

### Session Commands

| Command    | Description                         | Example                                           |
| ---------- | ----------------------------------- | ------------------------------------------------- |
| `start`    | Start a new session                 | `codepiper start -p claude-code -d /path/to/repo` |
| `parallel` | Start and compare isolated sessions | `codepiper parallel start -p codex -p opencode`   |
| `sessions` | List all sessions                   | `codepiper sessions --format json`                |
| `attach`   | Attach to a session                 | `codepiper attach <id>`                           |
| `send`     | Send text to a session              | `codepiper send <id> "what is 2+2?"`              |
| `keys`     | Send key sequences                  | `codepiper keys <id> ctrl+c`                      |
| `slash`    | Execute slash command               | `codepiper slash <id> status`                     |
| `tail`     | Tail session output                 | `codepiper tail <id> --follow`                    |
| `model`    | Get/switch model                    | `codepiper model <id> opus`                       |
| `logs`     | View event logs                     | `codepiper logs <id> --follow`                    |

`start --worktree` creates a new isolated branch. Use `--create-branch name`, `--branch existing` or `--base revision` to choose the starting point. For new branches, `--base` defaults to HEAD. Add `--keep-worktree` to retain even a clean checkout. `--validate` checks the directory before starting the session.

`start` supports `--dangerous` to bypass CodePiper policy checks for that session. This should only be used in trusted environments.

### Management Commands

| Command      | Description                | Example                                   |
| ------------ | -------------------------- | ----------------------------------------- |
| `retention`  | Preview history cleanup    | `codepiper retention --json`              |
| `daemon`     | Start the daemon           | `codepiper daemon --web --port 3456`      |
| `stop`       | Stop a session             | `codepiper stop <id>`                     |
| `kill`       | Force kill a session       | `codepiper kill <id>`                     |
| `resize`     | Resize session terminal    | `codepiper resize <id> 120 40`            |
| `policy`     | Manage permission policies | `codepiper policy get <id>`               |
| `policy-set` | Manage policy sets         | `codepiper policy-set list`               |
| `audit`      | View policy decision log   | `codepiper audit <id>`                    |
| `analytics`  | View analytics             | `codepiper analytics overview`            |
| `auth`       | Authentication management  | `codepiper auth status`                   |
| `providers`  | List provider capabilities | `codepiper providers --format json`       |
| `workspace`  | Manage workspaces          | `codepiper workspace list`                |
| `env-set`    | Manage environment sets    | `codepiper env-set list`                  |
| `workflow`   | Manage workflows           | `codepiper workflow create workflow.yaml` |
| `doctor`     | Health check               | `codepiper doctor`                        |

### Daemon Options

```
codepiper daemon [options]

Options:
  --web                  Enable web dashboard
  --port <port>          HTTP port (default: 3000)
  --web-dir <directory>  Custom web assets directory
  --detach               Run daemon in background

Environment Variables:
  CODEPIPER_SOCKET        Unix socket path (default: /tmp/codepiper.sock)
  CODEPIPER_DB_PATH       SQLite database path (default: ~/.codepiper/codepiper.db)
  CODEPIPER_WS_PORT       Separate WebSocket port (default: 9999)
  CODEPIPER_RETENTION_HOURS           Keep stopped and crashed sessions for this many hours (default 24, 0 disables automatic deletion)
  CODEPIPER_CLEANUP_INTERVAL_MINUTES  Extra cleanup passes every 1–1440 minutes (off by default)
  CODEPIPER_HTTP_PORT     HTTP port (default: 3000, overridden by --port)
  CODEPIPER_ALLOWED_ORIGINS       Comma-separated allowed origin hostnames for WebSocket and CSRF checks.
                                  Required when accessing the dashboard from a non-localhost domain
                                  (e.g., via reverse proxy, Cloudflare Tunnel, etc.).
                                  Localhost is always allowed implicitly
  CODEPIPER_FORCE_SECURE_COOKIES  Optional (`1`) to force `Secure` auth cookies behind TLS-terminating proxies
  CODEPIPER_TRUST_PROXY_HEADERS   Optional (`1`) to trust proxy headers (`X-Forwarded-For`, `X-Real-IP`, `X-Forwarded-Proto`) for client IP and secure-cookie inference
  CODEPIPER_MFA_QR_TIMEOUT_MS     Optional QR generation timeout in ms before manual-key fallback (default: 8000)
  CODEPIPER_PUSH_ENABLED  Optional daemon push delivery toggle (`1` to enable)
  CODEPIPER_PUSH_PUBLIC_KEY   Optional Base64URL VAPID public key for daemon push delivery
  CODEPIPER_PUSH_PRIVATE_KEY  Optional Base64URL VAPID private key for daemon push delivery
  CODEPIPER_PUSH_SUBJECT      Optional VAPID subject (`mailto:` or `https://` URL)
  VITE_PUSH_PUBLIC_KEY        Optional Base64URL VAPID public key for web push enrollment
```

Run `codepiper <command> --help` for detailed help on any command.

## Project Structure

```
codepiper/
├── packages/
│   ├── core/          # Shared types, event bus, config, errors
│   ├── daemon/        # Daemon with HTTP/WS API, analytics, policies
│   │   └── src/
│   │       ├── api/           # HTTP routes, WebSocket, analytics
│   │       ├── auth/          # Authentication service, middleware, rate limiter
│   │       ├── config/        # Pricing configuration
│   │       ├── crypto/        # AES-256-GCM encryption for env sets
│   │       ├── db/            # SQLite schema, migrations
│   │       ├── git/           # Git utilities (status, diff, log, branches)
│   │       ├── sessions/      # Session manager, tmux, transcripts, policies
│   │       ├── tracking/      # Token usage tracker
│   │       └── workflows/     # Workflow DSL, runner, built-in templates
│   ├── cli/           # CLI client (22 commands)
│   ├── web/           # React web dashboard (Vite + Tailwind + shadcn/ui)
│   └── providers/     # Provider adapters (currently claude-code overlay integration)
├── docs/              # Architecture, API, implementation docs
└── CLAUDE.md          # Development guidelines
```

## Architecture

### Daemon

- **Process**: Long-running daemon managing all sessions
- **Storage**: SQLite (sessions, events, transcript offsets, policies, token usage)
- **API**: HTTP over Unix socket (`/tmp/codepiper.sock`) + optional HTTP port
- **Streaming**: WebSocket for real-time PTY output and events
- **Web**: Serves React SPA when started with `--web`
- **Analytics**: Token tracking, model distribution, cost estimation
- **Cleanup** protects sessions referenced by pending and running workflows. The default cutoff is 24 hours. Set `CODEPIPER_RETENTION_HOURS=0` to disable startup and scheduled deletion. Optional scheduled passes remove at most 25 eligible sessions at a time.

### Providers

| Provider        | Status      | Transport                                     |
| --------------- | ----------- | --------------------------------------------- |
| **claude-code** | Production  | Tmux + native hooks + transcript tailing      |
| **codex**       | Foundation  | Tmux + input preflight policy checks          |
| **opencode**    | Interactive | Standalone tmux terminal with input preflight |

### Data Flow

```
Provider session (tmux)
    ├── Claude Code: Hooks → SessionStart/Notification/PermissionRequest/Stop
    ├── Claude Code: Transcript → token extraction → token_usage table
    ├── Codex and OpenCode: PTY stream + input preflight (no native hooks)
    └── Statusline (provider-dependent) → session metadata snapshots

Daemon
    ├── SQLite: sessions, events, token_usage, policies, workflows
    ├── Unix socket: CLI commands
    ├── HTTP: web dashboard API + static assets
    └── WebSocket: real-time PTY streaming
```

## Analytics

Token analytics are transcript-driven (currently strongest with Claude Code):

- **Token tracking** - Input, output, cache creation, cache read tokens per request
- **Model distribution** - Usage breakdown across Opus, Sonnet, Haiku
- **Cache efficiency** - Cache hit rate as percentage of total input tokens
- **Estimated API cost** - Equivalent cost if billed per-token (informational for Max plan users)

Codex usage can be partial. OpenCode contributes to session counts only. Missing usage does not mean the work was free.

Pricing configuration lives in `packages/daemon/src/config/pricing.ts` and can be updated when Anthropic changes rates.

## Disclaimer

CodePiper is provided "as is" without warranty. **You are solely responsible for compliance** with all third-party terms of service, including Anthropic's. If using CodePiper for automated or non-human-driven workflows, you **must** use API key billing (`--billing api`) per [Anthropic's Terms of Service](https://www.anthropic.com/legal/consumer-terms). See [LEGAL_NOTICE.md](LEGAL_NOTICE.md) for full details.

## Security

### Billing Modes

Sessions support two billing modes via `--billing` flag or `billingMode` API parameter:

- **`subscription`** (default) — Scrubs `ANTHROPIC_API_KEY`, uses Max plan billing. For interactive, human-driven use.
- **`api`** — Preserves `ANTHROPIC_API_KEY`, uses API billing. CodePiper requires a nonblank API key for automated Claude Code steps and rejects the step before launch if it is missing.

### Local-First Security

- Unix socket communication restricted to current user
- Unix socket API is trusted local access (no session token required)
- HTTP/WebSocket dashboard routes enforce session auth when auth is configured
- MFA disable/reset is CLI-only (`codepiper auth reset-mfa`) to reduce browser downgrade risk
- Browser-originated mutating HTTP API requests require same-origin or `CODEPIPER_ALLOWED_ORIGINS` match (CSRF mitigation)
- WebSocket upgrades gated by `Origin` header (CSWSH prevention) — only localhost and `CODEPIPER_ALLOWED_ORIGINS` accepted
- Input validation prevents injection attacks
- Audit logs for all permission decisions
- Remote access recommended via SSH port forwarding

## Development

```bash
# Run tests
bun test

# Run with coverage
bun test --coverage

# Lint
bun run lint

# Auto-fix
bun run lint:fix

# Formatting, lint, TypeScript, Bun's native checker and unit tests
bun run check

# Disposable terminal, retention, sign-in, browser and worktree tests
bun run test:integration

# Build first, then test the installed CLI, daemon and dashboard
bun run build:web
bun run pack:smoke:full
```

The development package uses the modules included in the archive and needs no postinstall script. To try a local build, use `npm install --global --ignore-scripts /absolute/path/to/codepiper-0.3.0-dev.0.tgz` with the path to your tested archive. The published 0.2.1 package still relies on its installer.

The installed test needs npm access, Git, tmux and Chromium. It checks the same archive under two temporary prefixes using default settings and `--ignore-scripts`. The full terminal and browser exercises use the second install. For a browser-free check, use `bun run pack:smoke:parallel`. To save the exact tested tarball, pass a new directory such as `bun run pack:smoke:full --out-dir ../verified-package`. [Packaging checks](scripts/README.md) describe the contents and limits.

## References

- [Claude Code CLI](https://code.claude.com/docs/en/cli-reference)
- [Claude Code Hooks](https://code.claude.com/docs/en/hooks)
- [Claude Code Settings](https://code.claude.com/docs/en/settings)
- [Bun 1.5 release notes](https://bun.com/blog/bun-v1.5)
- [Bun PTY API](https://bun.com/blog/bun-v1.3.5)
- [Tmux Manual](https://www.man7.org/linux/man-pages/man1/tmux.1.html)
- [Documentation Index](https://github.com/g3ortega/codepiper/blob/main/docs/README.md)
- [Provider Capability Matrix](https://github.com/g3ortega/codepiper/blob/main/docs/features/provider-capability-matrix.md)
- [Provider Extensibility Guide](https://github.com/g3ortega/codepiper/blob/main/docs/features/provider-extensibility.md)
- [Production Deployment Guide](https://github.com/g3ortega/codepiper/blob/main/docs/operations/production-deployment.md)
- [Troubleshooting](https://github.com/g3ortega/codepiper/blob/main/docs/operations/troubleshooting.md)
- [FAQ](https://github.com/g3ortega/codepiper/blob/main/docs/operations/faq.md)
- [Release Checklist](https://github.com/g3ortega/codepiper/blob/main/docs/operations/release-checklist.md)
- [Contributing](https://github.com/g3ortega/codepiper/blob/main/CONTRIBUTING.md)
- [Security Policy](https://github.com/g3ortega/codepiper/blob/main/SECURITY.md)
- [Changelog](https://github.com/g3ortega/codepiper/blob/main/CHANGELOG.md)
- [TODO](https://github.com/g3ortega/codepiper/blob/main/TODO.md)

## License

MIT
