# hook-forward

Claude Code runs this command for each hook. It sends the event to the daemon and prints the daemon's answer to a permission request. People do not run it.

CodePiper installs it for eight events: `SessionStart`, `UserPromptSubmit`, `Notification`, `PermissionRequest`, `Interrupt`, `Stop`, `StopFailure` and `SubagentStop`. [`overlaySettings.ts`](../../../providers/claude-code/src/overlaySettings.ts) writes the settings file and a script that sets these variables:

| Variable              | Value                    |
| --------------------- | ------------------------ |
| `CODEPIPER_UNIX_SOCK` | The daemon's socket      |
| `CODEPIPER_SESSION`   | The CodePiper session ID |
| `CODEPIPER_SECRET`    | The hook secret          |

Claude Code before 2.1.101 ignores every hook in the file when it does not know one of them.

## Request

The command reads Claude Code's JSON from stdin and sends it to `POST /hooks/claude` with the `X-CodePiper-Secret` header.

```json
{ "sessionId": "<CodePiper session ID>", "event": "PermissionRequest", "data": {} }
```

`data` is the JSON from Claude Code, unchanged. [`hooks.ts`](../../../daemon/src/api/hooks.ts) handles it.

## Answer

Only `PermissionRequest` prints something, because Claude Code can add the output of other hooks to the conversation.

| Decision | Output                                                                                         |
| -------- | ---------------------------------------------------------------------------------------------- |
| `allow`  | `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}` |
| `deny`   | The same with `{"behavior":"deny","message":"…"}`                                              |
| `ask`    | Nothing. Claude Code shows its own question                                                    |

`allow` can also carry `updatedInput` and `updatedPermissions`. The exit code is `0` for every decision, also for `deny`, and `1` when the event could not be sent.

Claude Code sends `PermissionRequest` only when it is about to ask. In auto mode it runs many tools without asking, and no policy sees them.

## Test

```sh
bun test packages/cli/src/commands/hook-forward.test.ts
```
