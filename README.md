# CodePiper

Run Claude Code, Codex or OpenCode in a tmux session and reconnect from a browser or terminal. To compare two fixes, start both agents at the same Git commit in separate worktrees. Review the changes before you choose one.

This branch contains the unreleased 0.3 development build. The [published 0.2.1 package](https://www.npmjs.com/package/codepiper/v/0.2.1) runs Claude Code and Codex. Use the checkout below for OpenCode, parallel runs, the history preview and the editor.

## Try a session

### Prerequisites

Use Linux, macOS or WSL. Install [Bun 1.5 or later](https://bun.com), [tmux 3 or later](https://github.com/tmux/tmux/wiki/Installing) and Node 24 for the web build. Git is required for worktrees and review.

Install and sign in to at least one provider **on the machine running the daemon**.

| CLI                                                     | Session behavior                                                                     |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| [Claude Code](https://code.claude.com/docs/en/overview) | Native hooks, permission requests, transcripts and token usage.                      |
| [Codex](https://developers.openai.com/codex/)           | Interactive terminal with input checks. The local CLI supplies model suggestions.    |
| [OpenCode](https://opencode.ai/docs/cli/)               | Requires `opencode --standalone`. Use `/models` and `/sessions` inside the terminal. |

Codex and OpenCode checks cover input sent through CodePiper. They cannot approve or block individual tools inside those CLIs. See [provider limits](docs/features/provider-capability-matrix.md).

### Install from source (development checkout)

If you have used CodePiper before, back up `~/.codepiper` while the daemon is stopped. Run these commands in the checkout.

```sh
bun install --frozen-lockfile
bun run build:web
bun run cli retention
CODEPIPER_RETENTION_HOURS=0 bun run cli daemon --web
```

The preview opens SQLite read-only. The last command keeps old sessions for this launch. Without the override, cleanup removes stopped and crashed sessions last updated more than 24 hours ago. See [which records survive](docs/api/metrics-and-maintenance.md).

Open [the dashboard](http://127.0.0.1:3000). On first use, sign in with the password printed in the daemon terminal, scan the QR code and enter the code from your authenticator. A background service won't print a bootstrap password. Use `bun run cli auth reset-password --generate` on that host if you need a new one.

Choose **New Session**, select your CLI and enter an absolute project path. Or open another shell in the checkout and run one of these examples with your own directory.

```sh
bun run cli doctor
bun run cli providers
bun run cli start -p claude-code -d /path/to/project --model sonnet --effort high
bun run cli start -p codex -d /path/to/project
bun run cli start -p opencode -d /path/to/project
bun run cli sessions
```

Use `bun run cli providers --models codex` to check the bundled list. A provider can restrict access to a model. [Model selection](docs/features/models.md) explains what CodePiper requests and what the provider reports.

### Return to a terminal

Close the browser and open **Sessions** to reconnect. Press **⌘ K** or **Ctrl K** outside the terminal to [switch sessions](docs/features/session-switcher.md). To attach directly, run `tmux attach-session -t codepiper-SESSION_ID`. Press **Ctrl B**, then **D** to detach without stopping the process.

- **Lost the launch reply?** Choose **Check Sessions** before starting again. On a different device, sign in to the same daemon and paste the [launch reference](docs/features/session-launch.md) into **Sessions → Find launch**.
- **Daemon restarted?** **Recover** reconnects to a surviving tmux pane. **Resume** starts a new process with the provider's conversation ID. A CodePiper ID alone cannot restore a provider conversation.
- **Need an old decision?** [Search history](docs/features/history.md) where the provider records it. The [session library](docs/features/session-library.md) searches names, paths and tags.

### Type a draft before pressing Enter

First check that `bun run cli send --help` lists `--draft`. Older clients can ignore the flag and submit the text.

```sh
bun run cli send SESSION_ID --draft -- "- revisar café --help"
```

This types one line into the live terminal. Read the line before pressing Enter. To submit from the CLI, use `bun run cli keys SESSION_ID enter` separately. [Terminal input](docs/features/terminal-flow.md) covers paste ordering and disconnections.

## Compare two approaches

From a clean Git project, choose **Parallel sessions** or give the CLI the project path.

```sh
bun run cli parallel start -d /path/to/project -p codex -p claude-code --label "Rounding rules"
bun run cli parallel list
```

Each terminal gets a separate worktree from the same commit. Open each one, confirm the trust prompt and enter the task. Select a changed file to [review lines](docs/features/review.md) or [navigate the diff](docs/features/editing.md). Notes and paused drafts stay in the signed-in tab. Save anything you need before reloading.

If one terminal fails, inspect its checkout before retrying. Stopping a terminal leaves its files in place. **Find checkouts** lists registered worktrees after the session record expires. Read [parallel sessions and cleanup](docs/features/parallel-sessions.md) before removing one.

## Run on another machine

Keep the daemon on the host with your projects. Use [SSH forwarding](docs/operations/production-deployment.md) to reach the dashboard. The local Unix socket grants control of the daemon. Keep it private. To select a different socket, use the same `CODEPIPER_SOCKET` for the daemon and CLI.

Claude subscription sessions drop `ANTHROPIC_API_KEY`. Automated Claude steps require API billing and a nonblank key. [Workflows](packages/daemon/src/workflows/WORKFLOW_DSL.md) describe how to configure each step.

## Development

```sh
bun run check
bun run test:models-smoke
bun run test:web
bun run test:parallel-smoke
bun run test:retention-smoke
bun run pack:smoke:full
```

`bun run check` covers formatting, lint, TypeScript and Bun tests. The [smoke tests](scripts/README.md) use disposable projects. The full package check needs npm access and Chromium. It installs the same archive with lifecycle scripts enabled and disabled.

[Documentation](docs/README.md) · [API](docs/api/README.md) · [Troubleshooting](docs/operations/troubleshooting.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changes](CHANGELOG.md) · [MIT license](LICENSE)
