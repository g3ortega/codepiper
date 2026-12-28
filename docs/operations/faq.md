# Frequently asked questions

## Which install do I need?

The npm `0.2.1` package includes the dashboard and supports Claude Code and Codex. Bun runs the CLI and daemon and must be installed separately. Use the [development checkout](production-deployment.md#choose-the-installation) for OpenCode, parallel sessions, model selection, history controls and the editor.

Run the daemon on Linux, macOS or Linux under WSL. The [package checks](../../.github/workflows/ci.yml) target Linux x64, Linux arm64 and Apple Silicon. Check the results for your release before relying on a particular target.

## Can I start work on a laptop and continue from my phone?

Yes. Leave the machine hosting the daemon awake and reachable. Open the [same dashboard](production-deployment.md#serve-https-through-nginx) on the phone and sign in. Both devices control the same terminals. A command sent from one device changes the prompt seen by the other.

Review notes and paused workflow drafts stay in the signed-in tab. Reloading or signing out clears them. [Message drafts](../features/editing.md#compose-a-message-on-a-phone) can keep text in that tab after a reload. Selected images disappear when you leave the composer.

## What survives a restart?

| What you want to keep | How to find or preserve it                                                                                                                                                                                                                                 |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Running terminal      | Closing the browser leaves it running. Before a planned shutdown, check **Settings → Daemon → Session Preservation**. The default stops sessions. **Recover** can reconnect to a surviving tmux process.                                                   |
| Provider conversation | **Resume** uses a known Claude Code or Codex conversation ID. In OpenCode, use `/sessions`. See [recovery](../features/session-launch.md#recover-or-resume).                                                                                               |
| CodePiper history     | In the development build, use **Keep history** or `bun run cli keep SESSION_ID`. This excludes the record from automatic cleanup. Review [retention](../api/metrics-and-maintenance.md#keep-history-during-an-upgrade) before starting an upgraded daemon. |
| Project edits         | Save the files in the checkout. [Locate retained worktrees](../features/parallel-sessions.md#recovery-and-cleanup) even after the session record expires. A history backup cannot restore uncommitted project changes.                                     |

The default database is `~/.codepiper/codepiper.db`. `CODEPIPER_DB_PATH` selects a different file. Existing records stay in the original file. The service user's home still holds keys and runtime files. See [backup and restore](production-deployment.md#back-up-before-an-upgrade).

## Why do the tabs and model choices differ by provider?

Claude Code supplies hooks and transcripts for permission decisions, message history and usage reports. Codex and OpenCode run interactively. CodePiper can check what it sends to them but cannot approve individual tool calls inside those CLIs. See the [provider matrix](../features/provider-capability-matrix.md).

The [model selector](../features/models.md) records a launch request. Codex suggestions come from the installed CLI. Claude's reported model comes from a transcript. Use `/models` inside OpenCode. When a price is missing, [cost estimates](../api/metrics-and-maintenance.md#estimate-token-costs) distinguish the priced subtotal from the unknown total.

## Which credentials do I use?

Sign in to the provider CLI on the host. For the dashboard, use the daemon's [first-run password and authenticator setup](production-deployment.md#first-sign-in). The local Unix socket grants control of the daemon to processes that can access it. Restrict access to the service account. [Login recovery](troubleshooting.md#sign-in-and-authenticator-codes) explains what to do if you lose the authenticator.

## Why do alerts appear in the dashboard but not on my phone?

Web Push also needs a reachable secure origin, notification permission and a browser subscription registered with a configured daemon. Use [push diagnostics](troubleshooting.md#push-notifications) on the device that should receive the alert.
