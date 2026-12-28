# Choose a model

Leave the model and effort blank to use the provider's defaults. To request a specific setup, pass either option or both.

```sh
codepiper start -p claude-code --model sonnet --effort high
codepiper providers --models codex
codepiper start -p codex --effort medium
```

[Claude Code](https://code.claude.com/docs/en/model-config) accepts aliases such as `sonnet` and full model IDs. For [Codex](https://developers.openai.com/codex/cli/reference), use an ID from the installed CLI or supply your own. The bundled list is local. Your account or provider may offer a different set. If you choose both a listed model and an effort, CodePiper checks that they work together before starting any terminal in the run. Use an effort from the list or omit it to let Codex choose. Custom IDs and launches without a local list still go through to Codex.

With [OpenCode](https://opencode.ai/docs/cli/tui/), start the terminal and use `/models`. Its standalone terminal takes no model settings from CodePiper.

## Compare two setups

Each `-p` starts a new candidate. Put its settings right after it. Here both candidates use the same committed files and model, with different effort levels.

```sh
codepiper parallel start -p claude-code --model sonnet --effort low \
  -p claude-code --model sonnet --effort high
```

Attach to each terminal and give it the same task. Use `codepiper parallel show <run-id>` to review [the changes](parallel-sessions.md) and the settings requested for each candidate, including failed starts.

## Check a session

```sh
codepiper model <session-id>
```

**Requested at launch** shows what CodePiper passed to the CLI. A provider can resolve an alias or reject a setting. Resuming through CodePiper reuses the saved request.

**Last transcript model** comes from the most recent assistant message with a valid model ID. Claude Code can report it after a reply. Codex and OpenCode sessions currently show `unknown`. Check the terminal for the active selection.

Open **Earlier replies** in model details to see recent changes in the transcript. `codepiper model ID` prints the earlier model IDs with times and event numbers. Read the surrounding messages with `codepiper history ID --around EVENT_NUMBER`. Several consecutive replies using one model appear once.

To switch, finish or save your draft and open `/model` in Claude Code or Codex, or `/models` in OpenCode. CodePiper never types a switch command into an active prompt.

If you previously passed model flags after `--`, those arguments still work on their own. Remove them before using the launch options. See the [models API](../api/models.md) for validation and compatibility.
