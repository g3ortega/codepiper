# Changelog

All notable changes to CodePiper are documented here.

This project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Preview startup cleanup with `codepiper retention` or `codepiper retention --json` before opening an existing database with the daemon.
- Type a single line with `send --draft`, inspect it in the live terminal and submit separately. Use `--` to send literal bullets and option names.
- Choose an installed CLI from the empty dashboard. Look up an interrupted session or parallel run by launch reference from another tab or the CLI.
- Inspect retained worktrees, compare edits after partial starts and reuse the original Git commit. Reopen review drafts while switching sessions in the same signed-in tab.
- Start two to four terminals at a single local Git commit, inspect overlapping edits, compare a file and export a ZIP of names and counts. The CLI, daemon and dashboard share the same runs.
- Search and pin live sessions, jump to waiting terminals and open Git directly from the switcher. Select lines, mark files reviewed and collect feedback with a final check for edits before copying.
- Exercise an installed tarball with four real Git worktrees, tmux and local stand-ins. Verify its installed dashboard from sign-in through review and teardown before retaining that archive.

- Launch OpenCode in a standalone tmux terminal and recover it across daemon restarts. Check prerequisites with `codepiper doctor`. Interactive use only.
- Search all session history, filter by tags and replace tags in the dashboard or API. Export scoped analytics to CSV.
- Edit YAML or JSON workflows locally, save a separate copy and inspect execution steps, timing and errors. The editor loads on demand.
- Compose and reorder policy rules, inspect a plain-language preview and preserve advanced filters. Global policy creation now sends the required explicit null session ID.
- Read Prometheus text metrics through the existing daemon. Enable optional periodic session cleanup with `CODEPIPER_CLEANUP_INTERVAL_MINUTES`.
- Check the build with `codepiper --version` or `GET /version`. Added browser coverage for the dashboard and documentation site.

### Runtime

- Require Bun 1.5.0 or later for this checkout. Use the native type checker alongside TypeScript, async Git reads, native patches and ZIPs, WebSocket flow control and precompressed dashboard bundles.

### Fixed

- Wait until the daemon can open its listeners and write its PID before expiring saved sessions. If a cleanup or usage write fails, roll back that pass, including failed launch records.
- Rebuild missing token usage at the saved event time. Use the same counters for live and recovered transcript events, and read old payloads one at a time.
- Reject mistyped daemon commands and malformed startup flags before opening a database. A typo such as `daemon statsu` could previously start the service and remove old sessions. Respect an explicit `--port 0` even when a dashboard port is configured.
- Reject unknown input options and contradictory Enter flags before sending. Earlier clients could drop parts of a prompt or press Enter after a typo.
- Honor `CODEPIPER_SOCKET` across session and workflow commands. Keep socket paths separate from session IDs, bind new provider callbacks to the selected socket and support `daemon -s`.
- Install the CLI and daemon without creating workspace links at install time. The manual npm release job checks the archive selected by the package tests and uses that file for publication.
- Keep a shared Git checkout while another known session uses it. Recover waiting states after a temporary tmux outage. Refuse automatic conversation recovery when a fork has no confirmed child ID.
- Defer dashboard reloads until the operator accepts the update. Clear private drafts on confirmed sign-out, including in other open tabs.
- Serve matching compressed dashboard assets even when npm extracts them before the original files. Reject mismatched variants during packaging.
- Preserve input order and bound pending work for slow WebSocket clients. Leave startup prompts to the operator.
- Preserve edited, untracked and ignored worktree files during stop and kill. Support the CLI worktree, branch, workspace and validation flags.
- Preserve Unicode, whitespace, rename origins, line endings and binary status in Git review. Compare root commits and distinguish index changes from working changes.

- Preserve partial UTF-8 and JSONL records at interruption. Commit events, usage and restart position together. Validate the accepted prefix on reopen, back off failed writes and drain completed records at exit.
- Reserve the tmux session before starting the real command to handle a server shutting down between launches. Wait for cleanup before exit callbacks.
- Propagate workflow cancellation into waits, retries and nested work. Prevent new automated Claude Code steps without a configured API key.
- Protect pending and running workflows from losing session events and step links during startup cleanup. Use the same retention policy for scheduled passes.
- Keep the onboarding smoke test on its own home, database, ports and socket. Start its HTTP listener explicitly.

### Development

- Updated Bun, Node, TypeScript, Biome, Vite, React, Tailwind, xterm, charts, workflow parsers, push delivery and the Astro documentation toolchain. Use the frozen lockfile. TypeScript stays on 6.0.3 for Astro checker compatibility.
- The default retention window remains 24 hours. Use `CODEPIPER_RETENTION_HOURS=0` on each launch to preserve history during an upgrade. Back up important records first.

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
