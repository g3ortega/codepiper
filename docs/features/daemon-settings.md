# Daemon settings

## Saved settings

Change these in **Settings → Daemon**, or send some of them to `PUT /settings/daemon`, for example `{"preserveSessions":true}`. `forwardSshAuthSock` and `codexHostAccessProfileEnabled` apply to sessions that you start afterwards. The others apply at once.

| Setting                                    | Default | Effect                                                                             |
| ------------------------------------------ | ------- | ---------------------------------------------------------------------------------- |
| `preserveSessions`                         | `false` | Leave terminals running in tmux when the daemon stops                              |
| `defaultPolicyAction`                      | `"ask"` | What happens to a Claude Code request that no rule matches: `"ask"` or `"deny"`    |
| `forwardSshAuthSock`                       | `true`  | Give sessions your SSH agent. Programs in the session can then sign with your keys |
| `codexHostAccessProfileEnabled`            | `false` | Start Codex with `--sandbox danger-full-access -a on-request`                      |
| `terminalFeatures.wsPtyPasteEnabled`       | `true`  | Send pastes over the WebSocket                                                     |
| `terminalFeatures.latencyProbesEnabled`    | `true`  | Measure terminal latency                                                           |
| `terminalFeatures.diagnosticsPanelEnabled` | `false` | Let Ctrl+Shift+D open the diagnostics panel in a terminal                          |
| `notificationsEnabled`                     | `false` | Create alerts at all                                                               |
| `systemNotificationsEnabled`               | `false` | Show browser notifications                                                         |
| `notificationSoundsEnabled`                | `true`  | Play a sound with an alert                                                         |
| `notificationEventDefaults`                | `{}`    | Turn alerts on or off by event name, such as `{"session.turn_completed":false}`    |
| `notificationSoundMap`                     | `{}`    | Choose a sound for each event                                                      |

`POST /settings/daemon/restart` returns `202`. Wait until `GET /health` answers again.

## Environment variables

Set these before you start the daemon. [`.env.example`](../../.env.example) lists the common ones.

| Variable                                                  | Default                     | Use                                                                                                                                                       |
| --------------------------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CODEPIPER_SOCKET`                                        | `/tmp/codepiper.sock`       | Local control socket. Set the same value for the CLI                                                                                                      |
| `CODEPIPER_DB_PATH`                                       | `~/.codepiper/codepiper.db` | SQLite file                                                                                                                                               |
| `CODEPIPER_HTTP_PORT`                                     | `3000`                      | Dashboard port. `--port` overrides it, and `--port 0` turns it off                                                                                        |
| `CODEPIPER_WS_PORT`                                       | `9999`                      | Separate WebSocket port for local clients. The dashboard does not need it                                                                                 |
| `CODEPIPER_SECRET`                                        | Generated                   | Secret that hooks use to call the daemon                                                                                                                  |
| `CODEPIPER_ALLOWED_ORIGINS`                               | Localhost only              | Addresses that may use the dashboard, separated by commas                                                                                                 |
| `CODEPIPER_FORCE_SECURE_COOKIES`                          | Off                         | `1` sends the sign-in cookie only over HTTPS                                                                                                              |
| `CODEPIPER_TRUST_PROXY_HEADERS`                           | Off                         | `1` reads the client address from the proxy. [Read this first](../../packages/site/src/content/docs/guides/remote-access/overview.mdx#daemon-environment) |
| `CODEPIPER_RETENTION_HOURS`                               | `0`                         | Age in hours at which stopped sessions are deleted. `0` keeps them                                                                                        |
| `CODEPIPER_CLEANUP_INTERVAL_MINUTES`                      | Off                         | Also check while the daemon runs, every 1 to 1440 minutes                                                                                                 |
| `CODEPIPER_API_RATE_LIMIT_MAX`                            | `300`                       | HTTP requests allowed for each client and window                                                                                                          |
| `CODEPIPER_API_RATE_LIMIT_WINDOW_MS`                      | `10000`                     | Length of that window                                                                                                                                     |
| `CODEPIPER_MFA_QR_TIMEOUT_MS`                             | `8000`                      | Time to draw the QR code before the page offers only the setup key                                                                                        |
| `CODEPIPER_STT_COMMAND_JSON`                              | None                        | [Speech-to-text command](../../packages/site/src/content/docs/api/rest.mdx#transcribe-audio) as a JSON array                                              |
| `CODEPIPER_STT_COMMAND`                                   | None                        | The same command as text, split at spaces                                                                                                                 |
| `CODEPIPER_STT_TIMEOUT_MS`                                | `45000`                     | Time limit for that command                                                                                                                               |
| `CODEPIPER_PUSH_ENABLED`                                  | Off                         | `1` turns on [Web Push](../operations/production-deployment.md#enable-web-push)                                                                           |
| `CODEPIPER_PUSH_PUBLIC_KEY`, `CODEPIPER_PUSH_PRIVATE_KEY` | None                        | VAPID key pair                                                                                                                                            |
| `CODEPIPER_PUSH_SUBJECT`                                  | `mailto:push@codepiper.dev` | VAPID contact. Use your own `mailto:` or `https:` address                                                                                                 |
| `CODEPIPER_WS_PTY_PASTE`                                  | On                          | `0` turns off WebSocket paste, whatever the saved setting says                                                                                            |
| `CODEPIPER_WS_PTY_PATCH`                                  | Off                         | `1` offers [screen patches](../../packages/daemon/src/api/WEBSOCKET.md#terminal-screens-and-replay) to clients                                            |

The CLI also reads `CODEPIPER_WORKFLOW_LOG_POLL_MS`, the time between checks in `codepiper workflow logs --follow` (default `1000`).

`VITE_PUSH_PUBLIC_KEY` is read when you build the dashboard and overrides the push key that the daemon sends. Leave it unset.
