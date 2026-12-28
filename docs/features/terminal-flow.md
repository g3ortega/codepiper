# Terminal input and slow WebSocket clients

A pasted prompt followed by Enter should reach one pane in that order, even if the first policy check takes longer than the next one. A different session can keep working during that wait.

## Input

The dashboard holds later keys for the same session until a paste receives a matching acknowledgement or its HTTP request succeeds. On rejection, disconnect or an unconfirmed paste after 30 seconds, it drops the waiting keys and asks you to check the pane. A failed acknowledgement never triggers an automatic resend. The dashboard uses HTTP when WebSocket dispatch is unavailable before sending. A local queue admits up to 256 waiting operations per session and 4 MiB including the operation in progress. Exceeding either limit discards the waiting batch and displays a warning. Other terminals can continue to accept input.

The daemon queues complete WebSocket operations by session, in the order it receives them across tabs. A paste joins the queue when its last chunk arrives. Send all chunks before sending a key that depends on the paste. Incomplete pastes never reach tmux.

Each operation runs the provider's existing policy checks when it reaches the front. Codex and OpenCode retain their input checks and audit records. A failed operation returns the existing error response and releases the next operation. For a command that depends on success, wait for its matching acknowledgement before sending Enter.

A successful `*_ack` with your `requestId` means the daemon finished dispatching the operation. For tmux that includes waiting for the tmux command to complete. An application inside the pane may still be processing the input. The daemon does not deduplicate request IDs or order WebSocket requests against separate HTTP clients.

### Limits per connection

| Resource                 | Behavior                                                                                                                                                                                      |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Incoming message         | Bun rejects messages over 64 KiB with close code 1009. The JSON parser checks the same bound.                                                                                                 |
| Logical paste            | Up to 2 MiB of UTF-8 in 512 ordered chunks. A surrogate pair split across chunks counts as one character. The existing limit of eight concurrent assemblies and 30-second expiry still apply. |
| Queued and running input | Pause socket reads at 32 operations or 256 KiB. Resume at eight or fewer operations and 64 KiB or less. Counts include input and the session and request IDs.                                 |
| Already decoded input    | Close with 1013 if another operation would exceed 2,048 pending operations or 4 MiB. A pause lasting 30 seconds also closes with 1013.                                                        |

Bun can finish delivering messages it already read. That is why the queue has hard limits as well as a pause threshold. Pausing affects reads on the entire connection, including new messages for other sessions on that tab. Already accepted work for independent sessions can keep running. Other connections keep reading and writing. The [per-operation rate limits](../../packages/daemon/src/api/WEBSOCKET.md#inbound-rate-limits) still apply.

On disconnect the daemon drops queued operations and partial pastes from that connection. Ending or detaching a session clears its pending work before another session reuses the ID. An operation already in progress can finish. If the socket closes before an acknowledgement, check the terminal before retrying.

## Delivery to tmux

Short literal writes use `tmux send-keys -l`. A following key waits for buffered writes, including a flush already in progress. Large input and strings containing a NUL or ending in a semicolon travel over standard input to `tmux load-buffer`. The same tmux command sequence pastes a uniquely named buffer into the exact target and deletes it. If the pane disappears, cleanup attempts to delete only that buffer. This avoids platform argument size limits. The buffer is briefly visible to clients with access to the same tmux server.

## Slow readers and reconnects

Bun accepts a frame when `send()` returns `-1`. The daemon queues subsequent frames for that client until `drain`. Adjacent live screens for the same terminal can collapse into the newest full snapshot. Its sequence may jump. The daemon sends a patch only when it has already sent or queued the matching base on that subscription. A new subscription with no replay starts with a full screen on the next update. Acknowledgements, errors, status changes, other topics and requested replay frames keep their positions. The existing outbound limits of 256 queued messages and 2 MiB still apply.

Reconnect and subscribe with `sinceSeq` set to the last applied sequence. Replay returns available newer full JSON snapshots. Each session retains up to 64 frames and 2 MiB of UTF-8 screen content, keeping at least the latest snapshot even when it exceeds that budget. Use `GET /sessions/:id/output` to refresh after a restart, a replay miss or an unusable patch. The dashboard already refreshes when it reconnects. The tmux process remains independent of the WebSocket.

The dashboard retries a lost connection indefinitely, with a delay capped at 30 seconds. Returning to the tab or going online triggers an immediate attempt. Use **Retry now** to try sooner. A confirmed sign-out closes the socket and stops retries. An unreachable server leaves the workspace intact. Reconnecting refreshes the session list and restores subscriptions. Unconfirmed input stays unconfirmed until you inspect the pane.

## Verification

Run the following from the checkout with Bun 1.5 and tmux available.

```sh
bun test packages/daemon/src/api/ws.test.ts packages/daemon/src/api/ws.flow.test.ts
bun test packages/web/src/lib/websocket.test.ts packages/web/src/components/terminal/orderedInput.test.ts
bun test packages/daemon/src/sessions/tmuxSession.test.ts -t 'WebSocket text'
```

The tests exercise native socket pause and resume, policy changes while queued, multiple tabs, teardown, replay, and an exact-limit paste into a raw tmux pane. They use temporary storage and synthetic input without invoking a model.

Bun describes [WebSocket read flow control in 1.5](https://bun.com/blog/bun-v1.5), the [server socket methods](https://bun.com/reference/bun/ServerWebSocket), [send status and drain](https://bun.com/docs/runtime/http/websockets#backpressure) and [subprocess standard input](https://bun.com/docs/runtime/child-process). The [tmux manual](https://man.openbsd.org/tmux.1#BUFFERS) documents named buffers and paste options.
