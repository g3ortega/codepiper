# Claude Code provider

For an interactive session managed by CodePiper, run the daemon and use the [CLI](../../cli/README.md).

```sh
codepiper start -p claude-code --model sonnet --effort high
codepiper attach <session-id>
```

The [daemon registry](../../daemon/src/providers/registry.ts) builds the tmux command. It passes Claude Code a settings file for this session. See [model selection](../../../docs/features/models.md) for aliases, effort and transcript observations.

## Inspect the settings without starting Claude

Run the [example](examples/basic-usage.ts) from the repository root.

```sh
bun --no-install --no-env-file packages/providers/claude-code/examples/basic-usage.ts
```

It lists the configured events and removes its temporary files. It sends no prompt and needs no account, daemon or network connection.

`generateOverlaySettings` writes `<session-id>.json` and `<session-id>.hook-forward.sh`. Give it a private output directory. On each write it sets the directory and script to mode `0700` and the JSON to `0600`. The script contains the session credential. Keep it out of logs and screenshots. Callers own the files they generate.

The [command hooks](https://code.claude.com/docs/en/hooks) share a script for `SessionStart`, `UserPromptSubmit`, `Notification`, `PermissionRequest`, `Stop`, `StopFailure`, `Interrupt` and `SubagentStop`. It forwards the event on standard input to the [CLI](../../cli/src/commands/hook-forward.ts), which posts to the daemon socket. Generating a settings file alone does not register a session with the daemon.

Claude Code 2.1.101 or later is required. Older versions ignore every hook in the file when they do not know one of them. `codepiper doctor` reports this.

## Run the tests

```sh
bun test --no-install --no-env-file packages/providers/claude-code/src/
bun --no-install --no-env-file scripts/tests/terminal-lifecycle-smoke.ts --models
```

The first command runs a generated hook against a temporary Unix socket. The second requires tmux and checks model selection and recovery with local stand-ins for Claude Code and Codex.
