# CodePiper architecture

Start with [one session from launch to cleanup](overview.md). The [recovery guide](refresh.md) covers interruptions and the checks that reproduce them. [Open questions](enhancements.md) lists work that still needs evidence.

| If you are changing         | Read                                                                                                                                                       |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP and WebSocket routes   | [API](../api/README.md), [socket protocol](../../packages/daemon/src/api/WEBSOCKET.md)                                                                     |
| Launch, resume or fork      | [Session lifecycle](../features/session-launch.md), [provider contract](../features/provider-extensibility.md)                                             |
| Git isolation               | [Parallel runs](../api/parallel.md), [retained worktrees](../api/retained-worktrees.md)                                                                    |
| Transcript or usage storage | [Database](../../packages/daemon/src/db/README.md), [history](../api/history.md), [cost estimates](../api/metrics-and-maintenance.md#estimate-token-costs) |
| Tool and input decisions    | [Policy evaluation](../../packages/daemon/src/sessions/POLICY_ENGINE.md), [Claude hook replies](../../packages/cli/src/commands/hook-forward.md)           |
| The editor and reviews      | [Draft ownership, comparison and keyboard controls](../features/editing.md)                                                                                |
| Verification or publication | [Checks](../../scripts/README.md), [branch protection](branch-protection.md), [release checklist](../operations/release-checklist.md)                      |
