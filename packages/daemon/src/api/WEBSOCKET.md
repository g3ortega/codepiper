# WebSocket protocol

Use `/ws` on the authenticated dashboard origin. The proxy must forward WebSocket upgrades. The [daemon API](../../../../docs/api/README.md#websocket-api) also describes the separate listener on port 9999.

## Message format

Send each operation as a separate JSON message after the socket opens. This browser example subscribes to a session and requests full screens newer than sequence 41.

```js
const endpoint = new URL("/ws", window.location.href);
endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
const socket = new WebSocket(endpoint);
const send = (message) => socket.send(JSON.stringify(message));
socket.onopen = () => {
  send({ op: "hello", version: 1, supports: { ptyPaste: true } });
  send({ op: "subscribe", topic: "session:abc123:pty", sinceSeq: 41 });
  send({ op: "subscribe", topic: "session:abc123:events" });
};
```

`hello` is optional. In `hello_ack`, `features` describes the server and `negotiated` lists the features enabled for this connection. Only advertise formats your client can decode. Control replies carry an `op`. Subscribed messages carry a `topic`.

| Topic                 | What to read                                                                                                                                                |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session:<id>:events` | `data` contains the session event. Use [history](../../../../docs/api/history.md) to catch up after reconnecting.                                           |
| `session:<id>:pty`    | `type` identifies a full screen or patch. `seq` orders frames for this session.                                                                             |
| `sessions`            | Session changes include `session_created`, `session_updated`, `session_deleted` and [`session_tags_updated`](../../../../docs/features/session-library.md). |
| `notifications`       | `type` is `notification_created`, `notification_read` or `notification_counts_updated`. Read its payload from `data`.                                       |

Session IDs in topics use ASCII letters, digits and hyphens. A connection supports up to 200 subscriptions. To stop one, send `{"op":"unsubscribe","topic":"session:abc123:events"}`. After a reconnect, subscribe again.

## Terminal screens and replay

```json
{
  "topic": "session:abc123:pty",
  "type": "pty_output",
  "seq": 42,
  "data": "Hello",
  "cursor": { "x": 5, "y": 0, "visible": true }
}
```

A `pty_output` frame replaces the screen. Its optional `cursor` describes the tmux cursor. Sequence numbers can jump when the daemon replaces queued screens with the most recent one.

If you negotiate `ptyPatch`, apply each `pty_patch` only to the screen identified by `baseSeq`. For example, this patch changes `Hello` to `Hello!`.

```json
{
  "topic": "session:abc123:pty",
  "type": "pty_patch",
  "baseSeq": 42,
  "seq": 43,
  "start": 5,
  "deleteCount": 0,
  "data": "!"
}
```

`CODEPIPER_WS_PTY_PATCH=1` and `CODEPIPER_WS_PTY_BINARY=1` enable the corresponding server features. Clients opt in separately through `supports.ptyPatch` and `supports.ptyBinary`. See the [dashboard decoder](../../../web/src/lib/websocket.ts) for the binary layout.

`sinceSeq` applies only to PTY subscriptions. Replay sends available full JSON screens with higher sequences, including on binary connections. Each session keeps up to 64 screens and 2 MiB of content, retaining at least its newest screen. After a daemon restart, missing replay or unusable patch, refresh with `GET /sessions/:id/output`. Event IDs and PTY sequences are independent.

## Terminal input

Use a fresh `requestId` for each operation. It accepts 1–128 ASCII letters, digits, hyphens or underscores. For text and keys the ID is optional, but successful dispatch has no acknowledgement without it.

```json
{ "op": "pty_input", "sessionId": "abc123", "requestId": "text-1", "data": "hello" }
```

```json
{ "op": "pty_key", "sessionId": "abc123", "requestId": "key-2", "key": "enter" }
```

For `pty_paste`, send every chunk on the same connection with the same `sessionId`, `requestId` and `chunkCount`. Begin at index zero. A paste joins the input queue only after the last chunk arrives.

```json
{
  "op": "pty_paste",
  "sessionId": "abc123",
  "requestId": "paste-3",
  "chunkIndex": 0,
  "chunkCount": 2,
  "data": "first "
}
```

```json
{
  "op": "pty_paste",
  "sessionId": "abc123",
  "requestId": "paste-3",
  "chunkIndex": 1,
  "chunkCount": 2,
  "data": "second"
}
```

A paste can contain up to 512 chunks and 2 MiB of UTF-8 data. Each connection can hold eight partial pastes for up to 30 seconds each. Check `negotiated.ptyPaste` before sending. `CODEPIPER_WS_PTY_PASTE=0` overrides the daemon’s `terminalFeatures.wsPtyPasteEnabled` setting.

### Input ordering

The daemon queues complete operations per session across connections. It checks policy before delivery. Successful dispatch returns `pty_input_ack`, `pty_key_ack` or `pty_paste_ack` with the session and request IDs. A dispatch failure uses the corresponding `_error` operation. A policy block can also include `code: "policy_blocked"`, `provider`, `policyAction` and `status` (`403` for a denial or `409` for an explicit approval request on a channel without interactive approvals).

A request ID correlates replies. Resending it can deliver input twice. If a connection drops before confirmation, inspect the pane first. See [input limits and disconnect behavior](../../../../docs/features/terminal-flow.md#input).

### Inbound rate limits

[The server](ws.ts) limits each inbound message to 64 KiB, including JSON overhead. Each connection has four independent counters reset together after ten seconds.

| Operations                                   | Messages per window |
| -------------------------------------------- | ------------------: |
| `hello`, `subscribe`, `unsubscribe` combined |                 120 |
| `pty_input`                                  |                 600 |
| `pty_key`                                    |               2,000 |
| `pty_paste` chunks                           |                 600 |

Exceeding a counter closes the socket with `1008` and `Rate limit exceeded`. Slow readers can queue up to 256 outbound messages and 2 MiB. Persistent backpressure or queue overflow can close the connection with `1013`.

## Verify changes

Run the server and client tests from the repository root.

```sh
bun test packages/daemon/src/api/ws.test.ts packages/daemon/src/api/ws.flow.test.ts
bun test packages/web/src/lib/websocket.test.ts packages/web/src/components/terminal/orderedInput.test.ts
```
