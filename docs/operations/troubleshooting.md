# Troubleshooting

Run checks on the machine hosting the daemon, as the user who started it. Examples use `bun run cli` from the development checkout. For [npm 0.2.1](production-deployment.md#choose-the-installation), use `codepiper` for the commands it supports. The development CLI adds model discovery, launch lookup, searchable history and retention controls.

## Check the running installation

```sh
bun --version
tmux -V
bun run cli --version
bun run cli doctor
bun run cli daemon status
```

With `--web` on the default port, also run `curl -fsS http://127.0.0.1:3000/api/health`. Use the actual port if it differs.

| Symptom                                               | Check                                                                                                                                                                                                                           |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/usr/bin/env: bun: No such file or directory`        | npm installs the CLI. Install Bun separately and check `command -v bun` in the service environment.                                                                                                                             |
| No tmux or provider command                           | Check the service account's `PATH` and provider login. The daemon can serve the dashboard without tmux, but starting a terminal requires tmux 3 or newer.                                                                       |
| Status reports a missing PID or an unreachable socket | Check `HOME`, `~/.codepiper/daemon.pid` and `CODEPIPER_SOCKET`. The default socket is `/tmp/codepiper.sock`. A custom service may use another one.                                                                              |
| Socket in use                                         | Check the existing service before starting another. The daemon checks an existing socket and refuses a live one or a regular file. Leave the path intact.                                                                       |
| Address in use                                        | The daemon needs a loopback WebSocket port (`CODEPIPER_WS_PORT`, default `9999`) even without the dashboard. `--port` selects only the HTTP listener.                                                                           |
| Dashboard absent or stale                             | Confirm `--web` and the port. In the checkout, run `bun run build:web` and check `packages/web/dist/index.html`. Plan a [safe restart](production-deployment.md#back-up-before-an-upgrade). npm packages include the dashboard. |

`status: "ok"` confirms that the HTTP handler answered. A nonzero `zombieSessionCount` means some active database entries have no matching managed process or tmux session. If `tmuxUnavailable` is true, CodePiper could not complete that check. Investigate the [terminal state](#missing-or-stalled-terminal) before starting replacements.

## Sign-in and authenticator codes

- **First run.** The daemon generates a password for web sign-in. A service log won't contain it. Use [first sign-in](production-deployment.md#first-sign-in) to get a new one from a private terminal.
- **QR code missing.** Choose **Can't scan? Enter setup key manually** and use the key in your authenticator. The daemon falls back to manual setup after eight seconds by default. `CODEPIPER_MFA_QR_TIMEOUT_MS` sets the timeout in milliseconds. If onboarding expired, sign in again in the same browser.
- **Code rejected.** Check the clocks on the host and the authenticator. Use an unused recovery code if necessary. If you hit a login rate limit, wait before the next attempt.
- **Lost authenticator and all recovery codes.** With access to the private Unix socket, `bun run cli auth reset-mfa` asks for confirmation, disables the current second factor and signs browsers out. Sign in on a trusted connection and use **Settings → Security → Enable 2FA** to enroll again. Store the new recovery codes.

`bun run cli auth status` reports the authentication configuration. Password and MFA reset commands use the local socket. These operations affect dashboard logins, separate from coding sessions.

## Missing or stalled terminal

1. **No launch reply.** Check **Sessions → Find launch** with the original launch UUID. The development CLI equivalents are `bun run cli sessions --launch-id UUID --json` and `bun run cli parallel list --launch-id UUID`. Replace `UUID` with your saved reference. A missing record alone does not prove the process never started.
2. **After a disconnect.** Run `bun run cli sessions` and `tmux list-sessions` as the daemon user. Check for `codepiper-SESSION_ID`. Make sure the service and shell see the same tmux socket. If a matching terminal survives, use **Recover** where offered. To observe a managed terminal without forwarding input, run `bun run cli attach SESSION_ID --follow`. Ctrl+C detaches the viewer.
3. **After the process exits.** Use **Resume** for a known Claude Code or Codex conversation. **Resume by ID** opens a new session with a provider conversation ID. For OpenCode, open the same project and use `/sessions` in the provider terminal. Inspect [remaining worktrees](../features/parallel-sessions.md#recovery-and-cleanup) before starting again.
4. **A permission question appeared.** Check the terminal. The daemon may have stopped before entering any text or after pasting it but before pressing Enter. Answer the question directly. If your text is already present, avoid sending it twice. See [message recovery](../features/editing.md#compose-a-message-on-a-phone).

## Missing provider or model

Run `bun run cli providers --format json` against the daemon. Check `claude --version`, `codex --version` or `opencode --version` on the host as appropriate. Confirm the working directory is an absolute path accessible to that account.

OpenCode requires the development checkout and a CLI supporting `--standalone`. For Codex, `bun run cli providers --models codex` reads the installed CLI's bundled list. Account access can differ. A Claude model requested at launch can differ from the one later [reported in a transcript](../features/models.md#check-a-session).

## History looks empty

**Sessions** searches metadata. **Logs** searches saved Claude Code messages. **Events** shows recorded payloads. Try **Search earlier** or [search from the CLI](../features/history.md#command-line). Codex and OpenCode do not supply CodePiper with Claude transcript events.

If sessions disappeared after restarting, check the service's home directory and `CODEPIPER_DB_PATH`. Run `bun run cli retention` with the same settings before another start. The preview describes records still in that database. It cannot recover deleted rows. To inspect older state, [restore a backup to a separate path](production-deployment.md#restore-a-snapshot).

## Dashboard works locally but fails remotely

First try the host's loopback URL. If that works, verify the [SSH tunnel](production-deployment.md#reach-the-dashboard-over-ssh) or [NGINX configuration](production-deployment.md#serve-https-through-nginx).

- **HTTP 403 on writes or WebSocket upgrade.** Check the browser hostname against `CODEPIPER_ALLOWED_ORIGINS` in the running service.
- **Login repeats.** Use a consistent browser origin. Check that HTTPS and secure-cookie settings agree. Verify that the proxy sends its own scheme to the daemon.
- **Page loads but output freezes.** Look for a `101` response on `/ws` in the browser network panel. Serve it through the dashboard host and port. Check proxy timeouts if it drops while idle.

## Push notifications

Open **Settings → Daemon → Notifications → Push delivery health** on the affected device. Confirm notification permission, browser support, the local subscription and whether the daemon has that endpoint. Choose **Refresh**, then **Resync** if the subscription is missing or keys changed. On an iPhone or iPad, open the [installed Home Screen web app](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).

If **Test push** reports zero deliveries, check the [VAPID settings](production-deployment.md#enable-web-push) and the failure or expiry counts. Local notification banners can still work when Web Push is unavailable.

## Report a reproducible issue

Include the installation method, CodePiper version or commit, OS, CPU architecture, Bun, tmux and provider versions. Describe the last successful action and the exact error. Remove credentials, private paths, prompts, launch references and terminal content before sharing diagnostics in a [GitHub issue](https://github.com/g3ortega/codepiper/issues).
