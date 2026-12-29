# Documentation

The user guide is the website. Its source is in [`packages/site/src/content/docs`](../packages/site/src/content/docs), and it covers installation, sessions, policies, workflows, remote access, and the CLI, HTTP and WebSocket references. This folder has the details that the guide leaves out.

## Use CodePiper

- [Start, recover and resume a session](features/session-launch.md)
- [What each provider supports](features/provider-capability-matrix.md) and [choosing a model](features/models.md)
- [Compare parallel sessions](features/parallel-sessions.md) and [review changes](features/review.md)
- [Tags and kept sessions](features/session-library.md) and [history search](features/history.md)
- [Write a workflow](../packages/daemon/src/workflows/WORKFLOW_DSL.md)

## Run the daemon

- [Settings and environment variables](features/daemon-settings.md)
- [Install on a server, back up and restore](operations/production-deployment.md)
- [History cleanup, metrics and cost estimates](api/metrics-and-maintenance.md)
- [Troubleshooting](operations/troubleshooting.md)

## Build on the API

- [API notes](api/README.md)
- [Launch references](api/session-launches.md), [history pages](api/history.md), [parallel runs and Git](api/parallel.md) and [worktrees left on disk](api/retained-worktrees.md)
- [WebSocket protocol](../packages/daemon/src/api/WEBSOCKET.md) and [input order and limits](features/terminal-flow.md)

## Change CodePiper

- [How it works](architecture/overview.md) and [open questions](architecture/enhancements.md)
- [Contributing](../CONTRIBUTING.md) and [test scripts](../scripts/README.md)
- [Add a provider](../packages/site/src/content/docs/contributing/adding-provider.mdx) or [a theme](features/theme-system.md)
- [Release checklist](operations/release-checklist.md)
