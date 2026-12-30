# Provider capabilities

`codepiper providers` prints this list for your daemon. `codepiper doctor` checks which CLIs are installed.

|                                         | ![](../../assets/providers/claude.svg) Claude Code | ![](../../assets/providers/codex.svg) Codex | ![](../../assets/providers/opencode.svg) OpenCode |
| --------------------------------------- | -------------------------------------------------- | ------------------------------------------- | ------------------------------------------------- |
| Provider ID                             | `claude-code`                                      | `codex`                                     | `opencode`                                        |
| Reconnect to a running terminal         | Yes                                                | Yes                                         | Yes                                               |
| Resume or fork by conversation ID       | Yes                                                | Yes                                         | No                                                |
| [Model and effort at launch](models.md) | Yes                                                | Yes                                         | No                                                |
| Extra provider arguments                | Yes                                                | Yes                                         | No                                                |
| Dangerous mode                          | Yes                                                | Yes                                         | No                                                |
| Hooks                                   | Yes                                                | No                                          | No                                                |
| Messages, events and token usage        | Yes                                                | No                                          | No                                                |
| Shows whether a turn is running         | Yes                                                | No                                          | No                                                |
| Policies check                          | Tool permission requests                           | Text sent through CodePiper                 | Text sent through CodePiper                       |

## Run OpenCode

CodePiper starts `opencode --standalone` in the project folder, so `opencode --help` must list that option.

```sh
codepiper start -p opencode -d /path/to/repo
codepiper attach <session-id>
```

OpenCode handles its own settings, sign-in and permission questions. Choose a model with `/models` and reopen a conversation with `/sessions`. When the process has ended, start a new session in the same folder.

## Policy and workflow limits

Claude Code asks CodePiper only when it is about to ask you. In [auto mode](https://code.claude.com/docs/en/permission-modes) it runs many tools without asking, and those calls never reach a policy. The hooks need Claude Code 2.1.101 or later.

For Codex and OpenCode, CodePiper checks the text, keys and pastes that you send through its API. A matching `deny` or `ask` rule blocks them. With no match, the default `ask` lets the input through and `deny` blocks it. CodePiper cannot check what you type directly in tmux or the tools that the provider runs.

| Workflow step                     | Claude Code | Codex | OpenCode |
| --------------------------------- | ----------- | ----- | -------- |
| Start a session and send a prompt | Yes         | Yes   | No       |
| Wait for the end of a turn        | Yes         | No    | No       |
| Extract a value from the reply    | Yes         | No    | No       |

CodePiper cannot tell when Codex has finished, so leave `wait` out of Codex steps. A `timeout` only sets when the step fails.
