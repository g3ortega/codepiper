# CLAUDE.md

This file provides guidance to Claude Code when working with code in this repository.

## Instruction Sources

- Root and scoped `AGENTS.md` files define workflow rules, invariants, and verification expectations.
- This `CLAUDE.md` file is the deep architecture and subsystem reference.
- Keep root/scoped AGENTS concise; keep broad architecture detail here.

## Project Overview

**CodePiper** is a remote orchestrator for managing multiple live interactive coding-agent sessions. Built with **Bun 1.5.0+ and TypeScript**. The development CLI and daemon validate the runtime at startup. The npm 0.2.1 release has separate requirements.

> **Meta note:** This project is sometimes developed from within CodePiper itself — Claude Code
> sessions orchestrated by CodePiper, building CodePiper. Inception-style self-hosting is not
> the default workflow, but when it happens, it's a powerful dogfooding loop.

Supports **Claude Code**, **Codex CLI** and interactive **OpenCode** in tmux. See the [provider matrix](docs/features/provider-capability-matrix.md).

Key capabilities:

- Spawn and resume multiple concurrent provider sessions
- Web dashboard with real-time terminal view, conversation rendering, and analytics
- Permission policy engine that answers Claude permission requests through its hook
- Transcript tailing with crash-safe byte-offset resumption
- Workflow orchestration via YAML/JSON DSL
- Token usage tracking and cost estimation
- Single-user authentication with TOTP MFA
- [Session switching](docs/features/session-switcher.md) and [line-by-line Git review](docs/features/review.md)
- [Parallel runs](docs/features/parallel-sessions.md) with a common Git base, retained worktrees and file comparisons

### Runtime and integration checks

The CLI and daemon enforce the Bun floor in `packages/core/src/runtime.ts`. Keep `.bun-version`, `packageManager`, `engines.bun`, Bun types and CI in sync. `bun run check` runs the regular and strict TypeScript builds, the daemon and CLI native Bun checks, lint, format and unit tests. `bun run test:integration` needs Git, tmux, Node and Playwright Chromium. `bun run pack:smoke:parallel` tests the installed CLI and daemon. `bun run pack:smoke:full` also drives the installed dashboard in Chromium. With `--out-dir` it saves that tested tarball only after the checks pass.

A parallel run resolves its base once. The launch records session metadata, including the original slot number and branch, so the daemon can reconstruct run membership after a restart. Stopping or killing a parallel process keeps the checkout. Reads compare independent filesystem snapshots. See [API limits](docs/api/parallel.md) and [ordered WebSocket input](docs/features/terminal-flow.md). Dashboard JS and CSS use build-time Bun gzip compression. Only hashed static bundles may override the default no-store response policy. npm can install variants in either order. Validate their contents independently of modification order.

## Architecture

### Packages

```
packages/
├── core/              # Shared types, event bus, config, errors
├── daemon/            # Long-running process: API server, DB, sessions, workflows, auth
├── cli/               # CLI client (user-facing commands + internal hook-forward)
├── providers/
│   └── claude-code/   # Claude Code overlay/settings provider (Codex and OpenCode are defined in the daemon registry)
└── web/               # React dashboard (Vite + Tailwind + shadcn/ui + Recharts + xterm.js)
```

### Daemon (`packages/daemon/`)

- **API server**: HTTP over Unix socket (`/tmp/codepiper.sock`) + optional HTTP port for web dashboard
- **Database**: SQLite via `bun:sqlite` with foreign key constraints
- **Sessions**: Provider registry with tmux runtime and per-provider capabilities
- **WebSocket**: Dashboard events and terminal output at same-origin `/ws`, plus the separate listener on port 9999 by default
- **Auth**: Single-user password + TOTP MFA with rate limiting
- **Analytics**: Token tracking, cost estimation, model distribution

### Provider Interface

```typescript
interface Provider {
  id: ProviderId;
  startSession(opts: { id; cwd; env; args?; model?; billingMode? }): Promise<SessionHandle>;
  sendText(sessionId, text): Promise<void>;
  sendKeys(sessionId, keys): Promise<void>;
  stopSession(sessionId): Promise<void>;
  onEvent(cb): void;
  switchModel?(sessionId, model): Promise<void>;
  getCurrentModel?(sessionId): string | undefined;
}
```

Implemented providers:

- `claude-code`: native hooks + transcript tailing + model switching
- `codex`: no native hooks, tmux input preflight policy channel (workflow `wait` types that depend on hook events and transcript `extract` are rejected at validation time)
- `opencode` launches `opencode --standalone` with input preflight. Live tmux adoption is supported. Provider resume, workflow sessions, native hooks, transcript tracking and model switches are unavailable.

### Data Flow

**Session lifecycle:**

1. Daemon generates UUID session ID
2. Merge environment sets before applying billing mode. Subscription mode removes `ANTHROPIC_API_KEY`. Automated Claude Code steps must have a nonblank API key. Clear `CLAUDECODE` in both modes.
3. Generate a settings overlay for the Claude Code provider.
4. Reserve the tmux session with a disposable command. Only reservation retries on server shutdown. Launch the provider once with `respawn-pane`.
5. **Session persisted to database** via `db.createSession()` (after successful tmux spawn)

**Event ingestion:**

- Claude Code hooks → structured events (SessionStart, Notification, PermissionRequest, Stop)
- [Transcript tailer](packages/daemon/src/sessions/TRANSCRIPT_TAILING.md) → SQLite transaction for events, token usage, accepted byte offset and prefix digest → post-commit events
- Tmux capture-pane → terminal snapshots and exit status → WebSocket frames. Wait for cleanup before exit callbacks can reuse the name.
- Statusline (optional) → session state snapshots

**Permission auto-handling:**

1. PermissionRequest hook arrives → PolicyEngine evaluates
2. Decision stored in database + audit log
3. If "allow" or "deny": `hook-forward` prints the decision for Claude. Never type an answer: menu numbers change, and "2" can mean "always allow"
4. If "ask": Claude shows its prompt and waits for the user

Claude raises this hook only when it would ask. In auto mode it runs lower-risk commands without asking, so policies do not see them.

For no-hook providers (e.g. Codex), daemon enforces policy on terminal input channels (`terminal_input` / `terminal_keys`) before dispatch. If policy default is `ask` with no matching rule, input is allowed; explicit `ask` matches are blocked (provider cannot render interactive approval prompt).

## Tmux Integration

**Why tmux?** Ink's `ink-text-input` treats programmatic `\r\n` as newline characters, not submit triggers. Tmux provides a real PTY where `tmux send-keys` is indistinguishable from physical keyboard input.

- Session name: `codepiper-<uuid>`
- Input: `tmux send-keys -t codepiper-<uuid> -l "text"` (literal text)
- Special keys: `tmux send-keys -t codepiper-<uuid> Enter`
- Output: `tmux capture-pane -t codepiper-<uuid> -p -e`
- Resize: `tmux resize-window -t codepiper-<uuid> -x <cols> -y <rows>` (NOT `resize-pane`)
- Cleanup: `tmux kill-session -t codepiper-<uuid>`
- **Recommends tmux 3.0+** (checked via `codepiper doctor`, warns if older)

## Claude Code Integration

### Three integration surfaces

1. **Hooks** (primary control plane) — SessionStart, Notification, PermissionRequest, Stop
2. **Transcript tailing** — JSONL from `transcript_path`, byte-offset resumption via SQLite
3. **Statusline** (optional) — heartbeat + metadata after assistant messages

### Settings overlay pattern

Per-session overlay file generated at spawn time:

- `claude --settings /path/to/overlay.json`
- Overlay configures hooks to call `codepiper hook-forward`
- Env vars passed: `CODEPIPER_UNIX_SOCK`, `CODEPIPER_SESSION`, `CODEPIPER_SECRET`

## Billing Modes

**Subscription** (default): Scrubs `ANTHROPIC_API_KEY` → Max plan billing. For interactive use.
**API**: Preserves `ANTHROPIC_API_KEY` → pay-per-token. **Required for automated workflows** per Anthropic ToS.
**Always scrubbed**: `CLAUDECODE` (controls session nesting, not billing).

See `LEGAL_NOTICE.md` for compliance details.

## Database Schema (SQLite)

22 tables defined in `packages/daemon/src/db/schema.sql`:

| Category      | Tables                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------ |
| Core          | `sessions`, `session_tags`, `events`, `transcript_offsets`                                 |
| Policy        | `policies`, `policy_decisions`, `policy_sets`, `policy_set_members`, `session_policy_sets` |
| Workflows     | `workflows`, `workflow_executions`, `workflow_steps`                                       |
| Analytics     | `token_usage`, `model_switches`, `transcript_content`                                      |
| Settings      | `workspaces`, `env_sets`, `daemon_settings`                                                |
| Auth          | `auth_config`, `auth_sessions`                                                             |
| Notifications | `session_notifications`, `session_notification_prefs`, `push_subscriptions`                |

**Design principle:** Persist first, process later. All state persisted to SQLite before processing.

## Daemon API

The API is accessed via Unix socket (CLI) or HTTP (web dashboard, prefixed with `/api`).

### Sessions (11 endpoints)

- `GET /sessions` — list all sessions
- [`GET /sessions` and `PUT /sessions/:id/tags`](docs/features/session-library.md) support search, filtering and tag replacement.
- `POST /sessions` — create session (`provider`, `cwd`, optional `dangerousMode`, billingMode/env/worktree)
- `GET /sessions/:id` — session details
- `POST /sessions/:id/stop` — graceful stop
- `POST /sessions/:id/kill` — force kill
- `POST /sessions/:id/resume` — resume stopped session
- `POST /sessions/:id/send` — send text (`{ text, newline? }`)
- `POST /sessions/:id/keys` — send key sequences (`{ keys: ["ctrl+c"] }`)
- `GET /sessions/:id/output` — current terminal capture
- `POST /sessions/:id/resize` — resize terminal
- `POST /sessions/:id/upload-image` — upload image for context

### Providers (1 endpoint)

- `GET /providers` — list provider runtime/capability metadata (for UI/CLI introspection)

### Model (2 endpoints, Claude Code only)

- `GET /sessions/:id/model`, `PUT /sessions/:id/model`

### Policies (5 endpoints)

- `GET /policies`, `POST /policies`, `GET /policies/:id`, `PUT /policies/:id`, `DELETE /policies/:id`

### Policy Sets (8 endpoints)

- CRUD: `GET /policy-sets`, `POST /policy-sets`, `GET /policy-sets/:id`, `PUT /policy-sets/:id`, `DELETE /policy-sets/:id`
- Members: `POST /policy-sets/:id/policies`, `DELETE /policy-sets/:id/policies/:policyId`
- Audit: `GET /policy-decisions`

### Session Policy Sets (4 endpoints)

- `GET /sessions/:id/policy-sets`, `POST /sessions/:id/policy-sets`
- `DELETE /sessions/:id/policy-sets/:setId`
- `GET /sessions/:id/effective-policies`

### Session Policies (2 endpoints)

- `GET /sessions/:id/policy`, `PUT /sessions/:id/policy`

### Events & Hooks

- `GET /sessions/:id/events` — all events with optional `?source=` filter
- `POST /hooks/claude` — hook event ingestion

### Analytics (7 endpoints)

- `GET /analytics/overview`, `/activity-timeline`, `/token-usage`, `/tokens-by-model`
- `GET /analytics/sessions-by-provider`, `/tool-usage`, `/policy-decisions`

### Git (9 endpoints, per session)

- `POST /parallel`, `GET /parallel`, `GET /parallel/:id`, `GET /parallel/:id/diff`, `GET /parallel/:id/report.zip`
- `GET /sessions/:id/git/status`, `/git/branches`, `/git/log`, `/git/diff`, `/git/file`, `/git/file-raw`, `/git/diff-stat`
- `POST /sessions/:id/git/stage`, `/git/unstage`

### Terminal (5 endpoints, per session)

- `GET /sessions/:id/terminal/info` — pane mode, scroll position, history size
- `POST /sessions/:id/terminal/mode` — enter/exit copy-mode
- `POST /sessions/:id/terminal/scroll` — scroll up/down/page
- `POST /sessions/:id/terminal/search` — search in terminal history
- `POST /sessions/:id/terminal/transcribe` — speech-to-text transcription for uploaded audio

### Workflows (10 endpoints)

- CRUD: `GET /workflows`, `POST /workflows`, `GET /workflows/:id`, `DELETE /workflows/:id`
- Execution: `POST /workflows/:id/execute`, `GET /workflows/:id/executions`
- Nested execution routes: `GET /workflows/:id/executions/:execId`, `POST /workflows/:id/executions/:execId/cancel`
- Execution ID routes: `GET /workflows/executions/:execId`, `POST /workflows/executions/:execId/cancel`

### Auth (11 endpoints)

- `GET /auth/status`, `POST /auth/setup`, `POST /auth/login`, `POST /auth/logout`
- `POST /auth/password`, `POST /auth/mfa/setup`, `/mfa/verify`
- `GET /auth/sessions`, `POST /auth/sessions/revoke-all`
- CLI-only: `POST /auth/cli/reset-password`, `/cli/reset-mfa`
- Onboarding requires password + MFA before issuing normal auth sessions (`mfaSetupRequired` state).

### Settings (13 endpoints)

- Daemon: `GET /settings/daemon`, `PUT /settings/daemon`, `POST /settings/daemon/restart`
  - Daemon settings include session preservation, fallback policy action (`ask|deny`), SSH agent forwarding, and terminal feature rollout flags/canaries
- Workspaces: `GET /workspaces`, `POST /workspaces`, `GET /workspaces/:id`, `PUT /workspaces/:id`, `DELETE /workspaces/:id`
- Env Sets: `GET /env-sets`, `POST /env-sets`, `GET /env-sets/:id`, `PUT /env-sets/:id`, `DELETE /env-sets/:id`

### Validation (2 endpoints)

- `POST /sessions/validate`, `POST /sessions/validate-git`

### Infrastructure

- `GET /health`, `GET /version` and [`GET /metrics`](docs/api/metrics-and-maintenance.md)
- `GET /ws` — WebSocket upgrade

## CLI Commands

User-facing commands + 1 internal:

| Command        | Description                                                                         |
| -------------- | ----------------------------------------------------------------------------------- |
| `auth`         | Authentication management (status, reset-password, reset-mfa, sessions, revoke-all) |
| `daemon`       | Daemon lifecycle (start, stop, status)                                              |
| `start`        | Start a new session                                                                 |
| `stop`         | Graceful session stop                                                               |
| `kill`         | Force kill session                                                                  |
| `resize`       | Resize session terminal                                                             |
| `sessions`     | List all sessions                                                                   |
| `attach`       | Attach to session (interactive or follow mode)                                      |
| `send`         | Send text to session                                                                |
| `keys`         | Send key sequences (ctrl+c, enter, arrows, etc.)                                    |
| `slash`        | Execute slash command                                                               |
| `tail`         | Tail session output log                                                             |
| `model`        | Get/switch Claude Code model                                                        |
| `policy`       | Manage policies (list, get, create, update, delete, toggle, default)                |
| `policy-set`   | Manage policy sets (list, get, create, update, delete, add/remove-policy)           |
| `audit`        | View policy decision audit log                                                      |
| `analytics`    | View analytics (overview, sessions, tools, costs, activity)                         |
| `providers`    | List supported providers and daemon-reported capabilities                           |
| `workspace`    | Manage workspaces (CRUD)                                                            |
| `env-set`      | Manage encrypted environment sets (CRUD)                                            |
| `logs`         | View event logs                                                                     |
| `doctor`       | Diagnostics (tmux/provider binaries, API key checks)                                |
| `workflow`     | Manage workflows (create, list, show, run, status, cancel, logs)                    |
| `hook-forward` | _Internal:_ Forward hook events from Claude Code to daemon                          |

## Web Dashboard

React SPA served by the daemon when started with `--web`:

- **Dashboard** — Session overview, active count, total messages, tokens
- **Sessions** — List/create/stop sessions, terminal view, conversation view
- **Analytics** — Token usage charts, model distribution, cache hit rate, cost estimation
- **Workflows** — Create and execute multi-session workflows
- **Policies** — Policy CRUD, policy sets, audit log
- **Settings** — Workspaces, environment sets, daemon settings
- **Auth** — Login and MFA setup (rendered as gate overlay, not a routed page)

Terminal uses xterm.js with tmux output polling plus cursor metadata sync. **Critical**: convert `\n` → `\r\n` before `term.write()`.

Key components:

- `TerminalView.tsx` — Terminal display, cursor/state rendering, scroll/search controls, desktop-first keyboard passthrough, wheel/touch handlers
- `InputBar.tsx` — Explicit input surface for touch/mobile paths
- `attachmentUtils.ts` — Shared image validation/extraction helpers for desktop terminal and mobile input paths
- `useInfiniteEvents.ts` — Shared infinite scroll hook (cursor pagination, IntersectionObserver, optional polling)

Build: `bun run build:web`
Run: `bun run daemon:web` or `bun run daemon -- --web --port 3456`

## Development

### Setup

```bash
bun install
```

### Running

```bash
bun run daemon                    # CLI-only (Unix socket)
bun run daemon:web                # With web dashboard on port 3000
bun run daemon -- --web --port 3456  # Custom port
```

### Testing

```bash
bun test                          # All tests
bun test --coverage               # With coverage
bun test --watch                  # Watch mode
bun test packages/core            # Specific package
```

### Git Worktree Workflow

Use worktrees for isolated feature/review work without disrupting the main checkout:

```bash
# Create worktree with new branch
git worktree add ../codepiper-worktrees/<name> -b <branch-name>

# Work in the worktree (independent working directory, shared git history)
cd ../codepiper-worktrees/<name>
# ... make changes, commit ...

# Rebase onto latest main (main may have advanced)
git rebase main

# Create a merge-ready branch (from main worktree)
git -C /path/to/main-worktree branch <merge-branch> <commit-sha>

# Cleanup
git worktree remove /path/to/worktree
git branch -d <worktree-branch>    # delete the worktree's branch
# <merge-branch> remains for PR/merge into main
```

**Key rules:**

- A branch checked out in one worktree cannot be checked out in another
- To create branches from another worktree's commits, use `git -C <path> branch <name> <sha>`
- Worktrees share reflog, stash, and remote tracking — only the working directory is separate

### Code Quality (Biome)

```bash
bun run lint                      # Check
bun run lint:fix                  # Auto-fix
bun run format                    # Format
bun run pre-commit                # lint:fix + typecheck + strict typecheck + test
```

Biome config: double quotes, semicolons, 2-space indent, 100 char line width, ES5 trailing commas.

### Key Simulation

```
Enter: \r or \n          Ctrl+C: \x03        Ctrl+D: \x04
Tab: \t                  Escape: \x1b        Ctrl+R: \x12
Arrow up: \x1b[A         Arrow down: \x1b[B
Arrow right: \x1b[C      Arrow left: \x1b[D
```

## Security

- **Unix socket** by default — restricted to current user
- **Auth**: Password (Argon2 hash) + TOTP MFA onboarding required before normal login sessions
- **Rate limiting** on login attempts
- **Environment encryption** (AES-GCM) for stored env sets
- **Input validation** on all API endpoints
- **Policy audit log** for all permission decisions
- **Remote access**: Recommended via SSH port forwarding, not direct exposure

## Known Issues & Gotchas

1. **Hook stdout**: Claude Code processes hook stdout as context for some events. Print nothing unless explicitly needed.
2. **Permission patterns**: Known docs issues around pattern syntax. Test defensively.
3. **Bun compile**: Dynamic imports can fail in `bun build --compile`. Use static imports for core providers.
4. **Task list sharing**: `CLAUDE_CODE_TASK_LIST_ID` env var shares task lists across sessions.
5. **Tmux resize**: Use `resize-window`, NOT `resize-pane` (detached sessions constrain pane to window size).
6. **xterm.js CRLF**: `tmux capture-pane` outputs LF only; must convert to CRLF before `term.write()`.

## Exploration Workflow

Feature explorations live in `.explorations/` (git-ignored). Multiple explorations may run
concurrently. Each gets its own namespaced directory.

```
.explorations/
├── tmux-modes/            # Example: tmux terminal modes feature
│   ├── EXPLORATION.md     # Research findings, design options, trade-offs
│   ├── spike/             # Throwaway prototype code
│   └── notes/             # Raw research notes, links, transcripts
├── control-mode/          # Example: another concurrent exploration
│   ├── EXPLORATION.md
│   └── spike/
└── ...
```

**Conventions:**

- One directory per feature, named descriptively (kebab-case)
- `EXPLORATION.md` is the primary deliverable per exploration
- Multiple explorations can be active simultaneously — keep them independent
- When an exploration graduates to implementation, reference it in the PR, then delete
- Explorations are local-only — they never enter version control

## Documentation Visuals

When writing or updating docs:

- Prefer ASCII diagrams for simple/local flows (short pipelines, basic component relationships).
- Use Mermaid for complex flows (multi-actor sequences, branching state behavior, lifecycle timelines).
- Keep diagrams close to the section they explain, and ensure labels match real file/module names.

## Site, Docs & Blog (`packages/site/`)

Astro 5 static site with MDX content collections, React islands, Tailwind CSS v4, and Expressive Code.

### Adding a Docs Page

1. Create `packages/site/src/content/docs/<section>/<slug>.mdx`
2. Frontmatter requires: `title`, `description`, `section` (one of: `getting-started`, `concepts`, `guides`, `api`, `contributing`), `order` (sort within section)
3. Add the page to the sidebar in `packages/site/src/layouts/DocsLayout.astro` (the `sidebar` array)
4. The dynamic route `pages/docs/[...slug].astro` picks it up automatically via the `docs` content collection

### Adding a Blog Post

1. Create `packages/site/src/content/blog/<slug>.mdx`
2. Frontmatter requires: `title`, `description`, `publishDate` (date), `tags` (string array)
3. Optional: `author` (defaults to "CodePiper Team"), `heroImage`, `draft` (true to hide)
4. The dynamic route `pages/blog/[...slug].astro` and blog index pick it up automatically
5. Restart the dev server after creating new files (Astro's glob loader doesn't hot-reload new files)

### Site Commands

```bash
bun run dev:site           # Dev server at localhost:4321
bun run build:site         # Production build
bun run check:site         # Astro type checking
bun run lint               # Biome lint (whole repo)
```

### Key Layouts

| Layout                | Purpose                                                                   |
| --------------------- | ------------------------------------------------------------------------- |
| `BaseLayout.astro`    | HTML shell: meta tags, OG, fonts, scroll reveal                           |
| `LandingLayout.astro` | Landing page: NavBar, Footer, JSON-LD schemas                             |
| `DocsLayout.astro`    | Docs: sidebar, TOC, prev/next, BreadcrumbList + conditional HowTo JSON-LD |
| `BlogLayout.astro`    | Blog posts: article header, tags, author, prose content                   |

### SEO Assets

- `public/robots.txt` — AI crawler directives
- `public/llms.txt` / `llms-full.txt` — LLM-readable project summaries
- JSON-LD: SoftwareApplication + FAQPage (landing), BreadcrumbList (docs), HowTo (quick-start)
- Sitemap with `priority` and `lastmod` via `serialize` callback in `astro.config.mjs`

## References

- [Claude Code CLI](https://code.claude.com/docs/en/cli-reference)
- [Claude Code Hooks](https://code.claude.com/docs/en/hooks)
- [Claude Code Settings](https://code.claude.com/docs/en/settings)
- [Bun PTY API](https://bun.com/blog/bun-v1.3.5)
- [Tmux Manual](https://www.man7.org/linux/man-pages/man1/tmux.1.html)
- [Tmux Control Mode](https://github.com/tmux/tmux/wiki/Control-Mode)
- [Tmux Advanced Use](https://github.com/tmux/tmux/wiki/Advanced-Use)
