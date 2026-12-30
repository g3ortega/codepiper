# CodePiper

CodePiper runs Claude Code, Codex and OpenCode in tmux on your machine. You can close the browser or lose the connection, and open the same terminal again from the dashboard, the CLI or tmux. Sessions, history and settings stay on that machine. The providers still receive what they normally do.

Version 0.2.1 on npm runs Claude Code and Codex. This checkout is 0.3 in development. It adds OpenCode, parallel sessions, history search, model selection and a workflow editor.

## Try a session

### Prerequisites

- Linux, macOS or WSL2
- [Bun 1.5 or later](https://bun.sh), and Node 24 to build the dashboard
- [tmux 3 or later](https://github.com/tmux/tmux/wiki/Installing)
- Git, for worktrees and reviews

Install and sign in to at least one CLI on the same machine. Choose it in **New Session** or use its flag with `start` and `parallel start`.

| CLI                                                                                      | Flag             | Check before starting                                  |
| ---------------------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------ |
| ![](assets/providers/claude.svg) [Claude Code](https://code.claude.com/docs/en/overview) | `-p claude-code` | `claude --version` reports 2.1.101 or later for hooks. |
| ![](assets/providers/codex.svg) [Codex](https://developers.openai.com/codex/cli/)        | `-p codex`       | `codex --version`                                      |
| ![](assets/providers/opencode.svg) [OpenCode](https://opencode.ai/docs/cli/)             | `-p opencode`    | `opencode --help` lists `--standalone`.                |

### Install from source (development checkout)

If you already use CodePiper, stop the daemon and [back up `~/.codepiper`](docs/operations/production-deployment.md#back-up-before-an-upgrade) first.

```sh
bun install --frozen-lockfile
bun run build:web
bun run cli retention
bun run cli daemon --web
```

`retention` shows what the start would delete and changes nothing. This version keeps all history [unless you set a limit](docs/api/metrics-and-maintenance.md#history-cleanup). Releases up to 0.2.1 delete stopped sessions after 24 hours.

Open `http://127.0.0.1:3000`, sign in with the password the daemon printed, and set up two-factor authentication. In **New Session**, choose **Browse** beside **Working directory**. Pick a folder on the machine running CodePiper and choose **Use folder**. To reuse it by name, choose **Save workspace**. Start with **Create Session**.

In the message box, choose **@** or type `@name` and press Tab to insert a file or folder path. Review the draft before sending. To check which checkout you’re using, open the folder icon beside the session ID.

You can also start a session from another shell in the checkout.

```sh
bun run cli doctor
bun run cli start -p claude-code -d /path/to/project
bun run cli sessions
bun run cli attach SESSION_ID
```

For the published version, run `npm i -g codepiper@0.2.1` and write `codepiper` for `bun run cli`.

### Return to a terminal

Open the session again in the dashboard or with [`attach`](packages/site/src/content/docs/api/cli.mdx#attach). Closing the page or detaching leaves the session running.

In this checkout, **Ctrl+C goes to the running program** during interactive use. Read the first line of `attach` before detaching. In local tmux, press the prefix (usually Ctrl+B), then `d`. For a connection through the daemon, press Ctrl+]. To watch without typing, use `attach SESSION_ID --follow` and press Ctrl+C to leave.

- After a daemon restart, **Recover** reconnects to a terminal that is still running. **Resume** starts a new process with the same Claude Code or Codex conversation.
- If you lost the reply when you started a session, [check it](docs/features/session-launch.md#if-a-launch-stalls) before you start another.
- `codepiper delete SESSION_ID` removes a stopped session's record, events and usage. Your files, worktrees and the provider's own conversation files stay.

## Compare two approaches

Each terminal gets its own Git worktree from the same commit.

```sh
bun run cli parallel start -d /path/to/project -p codex -p claude-code --label "Rounding rules"
```

Open the run under **Parallel sessions**. Choose **Draft task** to put the same text in the empty composers you select. Review and send it in each terminal, then compare their changes. The worktrees stay until you [remove them](docs/features/parallel-sessions.md#recovery-and-cleanup).

## Before you rely on it

- **Policies depend on the provider.** For Claude Code they check the requests where it would ask you, and in auto mode it runs many tools without asking. For Codex and OpenCode they check only the text you send through CodePiper. [Provider capabilities](docs/features/provider-capability-matrix.md)
- **CodePiper is not a sandbox.** Sessions run as your user. Anyone who can open the socket or sign in to the dashboard can run commands on the machine. Read [remote access](packages/site/src/content/docs/guides/remote-access/overview.mdx) before you open it to other devices.
- **Billing.** Claude Code sessions use your subscription, without `ANTHROPIC_API_KEY`, unless you add `--billing api`. Workflow steps always need the API key.

## More

[Documentation](docs/README.md) · [CLI](packages/site/src/content/docs/api/cli.mdx) · [API](docs/api/README.md) · [Troubleshooting](packages/site/src/content/docs/guides/troubleshooting.mdx) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changes](CHANGELOG.md) · [MIT license](LICENSE)
