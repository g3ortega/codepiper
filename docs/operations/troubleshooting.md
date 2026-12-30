# Troubleshooting a host

Start with [Troubleshooting](../../packages/site/src/content/docs/guides/troubleshooting.mdx) in the guide. This page has the checks that need a shell on the daemon's host. Run them as the daemon's user. In a checkout, write `bun run cli` for `codepiper`.

```sh
codepiper --version
codepiper doctor
codepiper daemon status
curl -fsS http://127.0.0.1:3000/api/health
```

| Symptom                                        | Check                                                                                                |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `/usr/bin/env: bun: No such file or directory` | Install Bun. For a service, check its `PATH` too                                                     |
| Provider or tmux not found                     | The service's `PATH`. It is often shorter than the one in your shell                                 |
| Missing PID or unreachable socket              | `HOME`, `~/.codepiper/daemon.pid` and `CODEPIPER_SOCKET`                                             |
| Socket in use                                  | Another daemon is running. Stop that one. Do not delete the socket                                   |
| Address in use                                 | `--port` for the dashboard, or `CODEPIPER_WS_PORT` for port 9999, which is used even without `--web` |
| Dashboard missing or old                       | `--web`, and in a checkout `bun run build:web`                                                       |

In the health reply, `zombieSessionCount` counts active sessions without a terminal. With `tmuxUnavailable: true`, that check could not finish.

## Sign-in and authenticator codes

- **No password.** A service does not print it. [Make a new one](production-deployment.md#first-sign-in).
- **No QR code.** Choose **Can't scan? Enter setup key manually**. If setup expired, sign in again.
- **Code rejected.** Compare the clocks of the host and the phone, or use a recovery code. After several failures, wait for the lock to end.
- **Lost authenticator and recovery codes.** Run `codepiper auth reset-mfa`. It turns off the second factor and signs out every browser. Then turn it on again in **Settings → Security**.

## Missing or stalled terminal

1. Run `codepiper sessions` and `tmux list-sessions`, and look for `codepiper-<session-id>`. If tmux has it, choose **Recover**.
2. To watch it without typing, run `codepiper attach <session-id> --follow`.
3. If the process ended, choose [**Resume**](../features/session-launch.md#recover-or-resume). Look for a [worktree with your changes](../features/parallel-sessions.md#recovery-and-cleanup) first.

## History looks empty

Check the service's `HOME` and `CODEPIPER_DB_PATH`, because the daemon may be using another database. `codepiper retention` counts the sessions in the one you select. It cannot bring back deleted ones, but a [backup](production-deployment.md#restore-a-snapshot) can.

## Dashboard works locally but fails remotely

- **403 when you save or open a terminal.** `CODEPIPER_ALLOWED_ORIGINS` does not have the address in your browser.
- **It asks you to sign in again and again.** With `CODEPIPER_FORCE_SECURE_COOKIES=1`, you must use HTTPS.
- **The page loads but the terminal is frozen.** In the browser's network panel, `/ws` must return `101`. If the terminal stops when idle, raise the proxy's timeout.

## Push notifications

Alerts in the dashboard and push are separate. On the device, open **Settings → Daemon → Notifications → Push delivery health** and check the permission and the subscription. Choose **Refresh**, then **Resync** if the subscription is missing or the keys changed. On an iPhone or iPad, open CodePiper from the [Home Screen](../../packages/site/src/content/docs/guides/pwa-install.mdx).

If **Test push** reaches zero devices, check the [VAPID keys](production-deployment.md#enable-web-push).
