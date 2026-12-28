# Transcript integration

Use the [checkpoint contract](TRANSCRIPT_TAILING.md) when modifying the reader. This page describes the boundary between a Claude Code session, the daemon and the dashboard.

## How a transcript enters the daemon

1. Claude Code reports a transcript path in its session-start hook. [The hook receiver](../api/hooks.ts) stores the session metadata and the hook event. If the session is managed locally it calls `SessionManager.setTranscriptPath`. A live terminal adopted after a restart can also supply the saved path.
2. [SessionManager](sessionManager.ts) looks up the checkpoint for that session and path. It registers one reader. A fresh path can arrive before the file exists. The reader waits for creation.
3. The callback accepts complete records synchronously. Session events, any linked token rows and the new checkpoint share a SQLite transaction. Live notifications are emitted after commit. Use the database for recovery if a browser misses an event.
4. Stop, kill and natural exit drain complete records after the writer exits. Detaching for a daemon restart preserves live tmux processes and leaves any unfinished suffix for the next reader.

A running terminal is a different resource from an attached reader. A provider without a transcript capability can have a perfectly healthy terminal and no structured history.

## Inspecting a test fixture

Use the [checkpoint tests](transcriptCheckpoint.test.ts) or a disposable test session you control. Avoid copying a real transcript or database into a bug report.

```sh
bun test packages/daemon/src/sessions/transcriptCheckpoint.test.ts
bun test packages/daemon/src/sessions/transcriptRecovery.test.ts
bun test packages/daemon/src/sessions/transcriptIntegration.test.ts
bun run test:terminal-smoke
```

The terminal smoke test uses shell stand-ins. It checks live process recovery independently from transcript durability. The checkpoint suite uses a temporary SQLite database and synthetic JSONL to exercise the durable path.

The local [events API](../../../../docs/api/README.md#events--logs) supports a source filter and an event ID cursor.

```http
GET /sessions/<id>/events?source=transcript&since=0&limit=50
```

The event ID from an API response, the byte offset in a file, and a WebSocket frame sequence serve different purposes. Do not substitute one for another. For a local fixture, bind the session ID and inspect the database without printing event payloads.

```sql
SELECT byte_offset, last_line_hash
FROM transcript_offsets
WHERE session_id = ?;

SELECT e.id, e.type, u.total_tokens
FROM events AS e
LEFT JOIN token_usage AS u ON u.event_id = e.id
WHERE e.session_id = ? AND e.source = 'transcript'
ORDER BY e.id;
```

## Diagnosing discrepancies

| Symptom                                     | What to check                                                                                                                                                                                                    |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A live terminal has no conversation tab     | Consult [provider capabilities](../../../../docs/features/provider-capability-matrix.md). Confirm the test session has an active reader and the expected path.                                                   |
| The checkpoint trails the last byte         | Check for an LF. An unfinished row, including a split character, should remain uncommitted.                                                                                                                      |
| A complete event is missing after reconnect | Compare the source, committed events and browser display separately. A missed notification should be recoverable from the API. Check for a failed transaction or malformed row.                                  |
| A usage total changes twice                 | Compare event IDs and file generations. Reopening an unchanged prefix should retain the checkpoint. Replacing accepted content starts another generation.                                                        |
| An upgrade retains an earlier gap           | Moving an offset back to the previous newline can repair a partial current record. It cannot infer older omissions. Preserve the original database and transcript before considering an explicit reconciliation. |
| Memory rises on an unusually large record   | The read window is bounded but a record may span many windows. Measure line lengths and the number of active readers using synthetic data.                                                                       |
| An operation appears slow                   | Separate initial prefix verification, time waiting for the next append, transaction latency, event dispatch and rendering. Time the same fixture on an otherwise idle machine.                                   |

The optional [TranscriptManager](transcriptManager.ts) helper and its tests serve consumers of the older asynchronous offset-store interface. Do not use its timer to infer the daemon’s durability window.
