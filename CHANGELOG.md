# Changelog

All notable changes to CodePiper are documented here.

This project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Before upgrading

- Back up `~/.codepiper`. This version keeps session history by default. Set `CODEPIPER_RETENTION_HOURS` to expire old stopped or crashed sessions at startup. Set `CODEPIPER_CLEANUP_INTERVAL_MINUTES` as well for periodic cleanup. Run `codepiper retention` to preview the next startup without opening the daemon.
- Use Bun 1.5.0 or later. Building the dashboard requires Node 24. Claude Code hooks require 2.1.101 or later. OpenCode needs `--standalone`.
- Interactive `attach` passes Ctrl+C to the running program. Detach with the keys printed on connection. Use Ctrl+] through the daemon or the tmux prefix followed by `d` in native tmux. Ctrl+C still exits `attach --follow`.
- Interrupted workflow runs now show as failed after a restart. Startup protects their sessions before marking the runs failed. A later cleanup can remove those sessions. Use `codepiper keep ID` to retain one.
- A saved `allow` rule without a condition no longer approves anything. Write `"tool": "*"` to allow every tool.
- `codepiper env-set update --var` changes the variables you name and keeps the others. Add `--replace` for the old behavior. The dashboard no longer empties the values you did not retype.
- Token and cost totals can be lower than before. Each reply, prompt and tool call counts once, on the day it was said.
- Behind a proxy, sign-in limits use the last address in `X-Forwarded-For` and ignore `X-Real-IP`.
- `GET /sessions/:id/events` returns up to 500 events per page. Follow `hasMore` for the rest.
- Removed `codepiper slash` (use `send`), `GET /sessions/:id/transcript/events` (use the history routes) and `CODEPIPER_WS_PTY_BINARY`.

### Sessions

- See whether Claude Code works, waits for you, is ready or failed. Codex and OpenCode report none of this, so CodePiper says that their terminal is open. Filter by **Waiting** to get the longest wait first.
- Commands accept a session’s name or the first characters of its ID. `resume`, `rename`, `tag` and `keep` are new, and `sessions --waiting` lists what needs you.
- Resume a conversation with the model it used last, or restart it with another one from the model details or `resume --model ID --restart`.
- Run Claude Code, Codex and OpenCode from the dashboard. Check installed commands with `codepiper doctor`. OpenCode runs as an interactive terminal.
- Pick a model and effort for Claude Code and Codex. Set up to three Claude Code fallback models. Inspect what you requested and what the provider reported with `codepiper model ID`.
- Filter by project, tag or provider and open **New Session** with the selected folder and provider. Use `codepiper sessions --project .` to include managed worktrees. The switcher shows provider logos, prioritizes waiting sessions and can include past sessions.
- Browse folders on the CodePiper machine when starting a session or parallel run, or saving a workspace. Workspace paths must point to directories.
- Tap **@** in a message or type `@name` and press Tab to insert a file or folder path from the session. You can still edit the draft before sending.
- Save a working directory as a named workspace from the session or parallel run form. Saving leaves the model and branch choices in place.
- Open the folder icon beside a session ID to copy the full path or ID. A managed worktree shows its own folder and its original repository.
- Search saved Claude Code messages and events, follow a match back to its context and export a conversation as Markdown or JSON. Delete a stopped session’s history with `codepiper delete ID`. Deletion leaves files and worktrees on disk.
- Review a single line in the terminal with `send --draft`. Use `--` before literal option names. Find a launch by reference when a reply is lost. Opening a saved session does not start another process.

### Review and workflows

- Start two to four terminals from one Git commit. Draft the same task for selected terminals and send each copy separately. Compare overlapping edits, inspect partial launches, find retained checkouts, reuse the original commit and export a ZIP of names and counts.
- Review staged and working changes separately. Mark files reviewed, pause a note, preview feedback and send it to the session or copy it. Check the file version before staging reviewed text or sending notes.
- Validate and edit YAML or JSON workflows. Inspect step history, timing and errors. Edit a policy with the rule preview and reorder rules by keyboard or mouse. A workflow keeps its comments, and an older draft never replaces a newer save.
- Read Prometheus metrics and export filtered analytics to CSV. Claude Code usage includes completed subagents. When a rate is missing, the dashboard shows a priced subtotal.

### Fixes

- Refuse a message while the screen shows a question or menu that CodePiper recognizes. This covers Claude Code, Codex and OpenCode, also in phone-sized terminals. You can still answer in the terminal.
- Keep Enter, Space and pasted text on the focused dashboard control. Previously the terminal could receive them while you used a button or tab.
- Write the next message while one is on its way. A failed message waits beside it. Keep a draft through scrolling, history recall and a lost connection.
- Follow a Claude conversation after `←` or `/fork`, and end its background job with Stop. Keep a subagent's question visible until you answer it.
- Report a tmux that stops answering instead of waiting for it. Send prompts only to the agent's own pane, also when the window is split.
- Reject mistyped daemon commands before opening SQLite. Wait for listeners and the PID file before cleanup. Roll back a failed cleanup and usage backfill together.
- Resume incomplete transcript reads from the last committed record. Store each event, its usage and the next offset together. Credit missing usage to the original event time.
- Preserve edits and shared checkouts during teardown. Recover live panes and waiting states after an outage. Never resume a fork as its parent when its ID is unknown.
- Answer Claude Code permission requests using the hook response. Rules only see requests where Claude would ask. Reject unknown policy fields and skip saved allow rules without conditions.
- Keep terminal input in order after reconnects. Bound the queue for slow clients and read terminals that nobody watches with one tmux call per second. Honor the selected socket for CLI commands and provider callbacks.
- Cancel nested workflow steps, retries and waits. Reject missing variables in prompts, working directories and conditions before using them.
- Clear private drafts on sign-out across open tabs. Leave an active review open until the user accepts a dashboard update.
- Keep text entered with an input method in Firefox. Release the microphone and cancel pending transcription when you leave a terminal.
- Install without workspace links or lifecycle scripts. Verify the archive, compressed dashboard assets and provider SVGs before release. Load the editor only when needed.

## [0.2.1] - 2026-02-21

### Added

- Added `test:onboarding-smoke` scenario test to validate first-run auth onboarding end-to-end (bootstrap password, MFA setup, and final authenticated state).
- Added onboarding smoke coverage to release smoke gate to catch onboarding regressions before publishing.

### Fixed

- Fixed MFA setup screen retry/race behavior that could leave onboarding stuck on “Generating authenticator QR code...”.
- Improved setup page MFA retry behavior so failed attempts can be retried cleanly without refresh.

## [0.2.0] - 2026-02-21

### Added

- First-run bootstrap password flow for web onboarding when no password exists.
- CLI password rotation generator (`codepiper auth reset-password --generate`).
- Onboarding-aware auth status signals (`onboardingPending`) across daemon and web auth state.

### Changed

- Enforced MFA-first onboarding flow for initial web sign-in.
- Improved onboarding and production docs for bootstrap password, remote origin allowlisting, and CSRF/WS origin controls.
- Updated setup/login UI copy and recovery flow for clearer first-run guidance.

### Fixed

- Added QR generation timeout with manual-key fallback to prevent MFA setup hangs on constrained VPS environments.
- Hardened MFA setup handling in API/UI paths with explicit failure and retry behavior.

## [0.1.4] - 2026-02-20

### Fixed

- Normalized npm `bin` path (`bin/codepiper`) to prevent npm publish auto-correction.

## [0.1.3] - 2026-02-20

### Fixed

- Hardened npm trusted-publishing workflow to avoid stale auth token bleed in CI.
- Added a valid top-level CLI `bin` shim (`bin/codepiper`) for npm compatibility.
- Improved package metadata description for npm listing clarity.

### Changed

- Expanded release checklist with Bun manual publish notes and npm-vs-GitHub-registry guidance.
