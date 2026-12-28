# Daemon settings

Open **Settings → Daemon** or read `GET /settings/daemon`. The response wraps the saved values in `settings`. Send a partial object to `PUT /settings/daemon`. For example, `{"preserveSessions":true}` tells the daemon to leave running terminals in tmux during a graceful shutdown.

## What survives a restart

| Setting                         | Default | Effect                                                                                                                                                                          |
| ------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `preserveSessions`              | `false` | Leave running tmux processes for [recovery](session-launch.md#recover-or-resume) on the next start.                                                                             |
| `defaultPolicyAction`           | `"ask"` | Claude asks the operator when no rule matches. The other accepted value is `"deny"`. [Input checks](provider-capability-matrix.md#policy-and-workflow-limits) work differently. |
| `forwardSshAuthSock`            | `true`  | Pass the SSH agent socket and PID to new sessions. Programs that can use that socket can ask the agent to sign.                                                                 |
| `codexHostAccessProfileEnabled` | `false` | Start new Codex sessions with `--sandbox danger-full-access -a on-request`. Explicit dangerous mode takes precedence.                                                           |

Changing the launch settings leaves existing processes alone. `POST /settings/daemon/restart` returns `202` when the daemon accepts the request. Wait for `GET /health` to succeed on the new process and inspect the sessions.

**Keep history** [excludes one session from expiration](session-library.md#keep-history). To change the age cutoff for the whole daemon, [set the environment before startup](../api/metrics-and-maintenance.md#schedule-cleanup).

## Terminal and notifications

The `terminalFeatures` object controls WebSocket paste (`wsPtyPasteEnabled`, on), latency measurements (`latencyProbesEnabled`, on) and the diagnostics panel (`diagnosticsPanelEnabled`, off). Older clients can send rollout percentages. The dashboard uses the switches. The retired `codexAppServerSpikeEnabled` field stays false. All three providers run in tmux.

Use `systemNotificationsEnabled` and `notificationSoundsEnabled` for global preferences. `notificationEventDefaults` maps event names to booleans. `notificationSoundMap` maps events to sound IDs. A session can [override the defaults](../api/README.md#notifications).
