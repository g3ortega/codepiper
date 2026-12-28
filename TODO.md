# TODO

Planned work and known improvements for CodePiper.

## Web Dashboard

- [x] E2E tests (Playwright)
- [x] Search and pin live sessions, compare worktrees and collect line-anchored feedback
- [ ] Virtual scrolling for large session lists (if needed beyond pagination)
- [x] Cover responsive dashboard navigation, keyboard access and large text with browser tests
- [ ] Conduct a screen reader audit across settings, terminal, dialogs and workflow editing
- [x] Export analytics to CSV
- [x] Workflow execution sequence visualization
- [x] Monaco editor for workflow YAML/JSON editing
- [x] Visual policy rule builder with ordered conditions and a preview

## Notifications

- [x] Add "Send test notification" action (daemon endpoint + settings button) for end-to-end push/system validation

## Session Management

- [x] Configurable cleanup schedule (periodic, not just on daemon startup)
- [x] Allow history retention across upgrades and protect active workflow records at startup
- [ ] Per-session "writable roots" (restrict file access scope)
- [ ] Denylist patterns for `.env`, secrets, credentials
- [x] Session tagging and search
- [x] Parallel launches from a frozen Git revision and retained worktrees for review

## Infrastructure

- [x] `/metrics` endpoint for Prometheus monitoring
- [x] Health check includes zombie session count
- [ ] Docker containerization
- [x] CI quality + security pipeline (GitHub Actions)
- [x] Production deployment guide
- [x] Verify the local tarball, installed CLI version, daemon imports and installed four-terminal workflow
- [ ] Rehearse the next release workflow and validate published artifacts afterward
- [x] Linux arm64 CI smoke path
- [ ] Configure npm trusted publishing and retire the publish token. The workflow uses OIDC for provenance and still authenticates with `NPM_TOKEN`.
- [x] CONTRIBUTING.md

## Testing

- [x] Verify an interrupted transcript before and after commit using a child process and SQLite
- [ ] E2E tests with a real Claude Code instance (requires API billing)
- [x] Check an unsent draft in standalone OpenCode 2.3.0 and 2.6.7 terminals across a daemon restart on macOS
- [ ] Run a signed-in OpenCode session on supported platforms and document the verified CLI versions
- [x] Run concurrent terminal lifecycle and recovery checks with six local stand-ins
- [ ] Measure sustained load at target concurrency with a representative workload

## Performance

- [ ] Tmux control mode for structured output (replace capture-pane polling)
- [x] Stream terminal snapshots to the dashboard over WebSocket with sequence-based replay
- [x] Collect exit status during normal tmux captures instead of spawning a watchdog per healthy tick
- [ ] Measure tmux CPU and process counts under mixed interactive and idle sessions on Linux and macOS
- [ ] Connection pooling for multi-session scenarios

## Documentation

- [x] API reference with request/response examples (`docs/api/`)
- [x] Architecture diagrams (`docs/architecture/`)
- [x] Troubleshooting guide
- [x] FAQ
