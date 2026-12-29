# Terminal input order and slow clients

This page is for people who write a WebSocket client or change the terminal code. [WEBSOCKET.md](../../packages/daemon/src/api/WEBSOCKET.md) has the messages.

## Input

The daemon runs the operations of one session one at a time, in the order they arrive, from all WebSocket connections. HTTP requests are not part of that order. A paste takes its place when its last chunk arrives. Each operation passes its policy check when its turn comes. If one fails, the next still runs, so wait for the acknowledgment before you send an Enter that depends on it.

An acknowledgment means that tmux accepted the input. The program in the terminal may not have read it yet. The daemon does not recognize repeated request IDs, so sending again can type the text twice.

The dashboard holds later keys until a paste is confirmed. If the paste fails, or nothing confirms it in 30 seconds, it drops those keys and asks you to look at the terminal.

A message from the composer takes its place in the same line, together with the upload of its images. During that upload, Ctrl+C and Escape do not wait. If the input before a message fails, the message is not sent and stays in the composer.

### Limits for each connection

| What          | Limit                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------ |
| Message       | 64 KiB. A larger one closes the connection with `1009`                                           |
| Paste         | 2 MiB in 512 chunks. Eight unfinished pastes, for 30 seconds each                                |
| Waiting input | At 32 operations or 256 KiB the daemon stops reading from the connection until the queue shrinks |
| Hard stop     | Closes with `1013` at 2,048 operations or 4 MiB, or after a pause of 30 seconds                  |

[Rate limits](../../packages/daemon/src/api/WEBSOCKET.md#inbound-rate-limits) also apply. When a connection closes, its waiting input is dropped, but an operation that already started can finish.

## How often the daemon reads a screen

A terminal is read up to ten times a second while a client subscribes to its `pty` topic, while it starts, and while it waits for a permission answer. A new subscriber gets the current screen at once.

For all other terminals together the daemon starts one `tmux list-panes` a second. It tells which of them ended or wrote something, and only those are read. So `codepiper tail` can be up to a second behind when no dashboard shows the session.

## Slow readers and reconnects

When a client reads slowly, the daemon skips old screens of a terminal and sends the newest, so `seq` can jump. Acknowledgments, errors, status changes and other topics are not skipped. A client with 256 messages or 2 MiB waiting is disconnected.

After you reconnect, subscribe with the last `seq` you applied. The daemon keeps the last screen of each session and sends it if it is newer. If nothing comes, or the daemon restarted, read `GET /sessions/:id/output`.

## How text reaches tmux

Short text goes through `tmux send-keys -l`. Long text, and text that has a NUL or ends in a semicolon, goes through a named `tmux load-buffer`, which is pasted and deleted in one tmux command. This avoids the size limit for command arguments. Other clients of the same tmux server can see the buffer for that moment.

A person can scroll or open the list of sessions in tmux itself, also through `codepiper attach`. Each input first leaves these modes, which would take the keys as their own commands.

The daemon reads and writes only the pane that it started for the provider. A person can open another pane beside it and close it again.

A tmux command that gives no answer in ten seconds is stopped, and its input fails. That input can still arrive when tmux goes on. A tmux that hangs never changes the state of a session.

## Tests

```sh
bun test packages/daemon/src/api/ws.test.ts packages/daemon/src/api/ws.flow.test.ts
bun test packages/web/src/lib/websocket.test.ts packages/web/src/components/terminal/orderedInput.test.ts
bun test packages/daemon/src/sessions/tmuxSession.test.ts -t 'WebSocket text'
```
