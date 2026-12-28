# CodePiper guides

## Start and recover sessions

- [Install from source and sign in](../README.md#try-a-session)
- [Choose a provider](features/provider-capability-matrix.md) and [set a model](features/models.md)
- [Launch a session and recover a lost reply](features/session-launch.md)
- [Switch live terminals](features/session-switcher.md) or [find a saved session](features/session-library.md)
- [Search conversation history and events](features/history.md)
- [Compare parallel worktrees](features/parallel-sessions.md), [review code](features/review.md) and [edit workflows](features/editing.md)
- [Check terminal input on a slow connection](features/terminal-flow.md)
- [Write a workflow](../packages/daemon/src/workflows/WORKFLOW_DSL.md)

## Run the daemon

- [Runtime dependencies](../packages/daemon/README.md#runtime-dependencies) and [settings](features/daemon-settings.md)
- [Retention, token usage and cost estimates](api/metrics-and-maintenance.md)
- [Remote access](operations/production-deployment.md) and [security policy](../SECURITY.md)
- [Troubleshooting](operations/troubleshooting.md) and [common questions](operations/faq.md)

## Build an integration

- [CLI commands](../packages/cli/README.md) and [HTTP and WebSocket API](api/README.md)
- [Launch references](api/session-launches.md), [models](api/models.md) and [history](api/history.md)
- [Parallel runs](api/parallel.md) and [retained worktrees](api/retained-worktrees.md)
- [Provider adapters](features/provider-extensibility.md) and [themes](features/theme-system.md)

## Change CodePiper

- [Architecture](architecture/README.md) and [recovery decisions](architecture/refresh.md)
- [Contributing](../CONTRIBUTING.md), [local checks](../scripts/README.md) and [branch protection](architecture/branch-protection.md)
- [Release checklist](operations/release-checklist.md) and [change history](../CHANGELOG.md)
