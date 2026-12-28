# Transcript checkpoints

[SessionManager](sessionManager.ts) ingests Claude Code JSONL from the path announced by the provider. Codex and OpenCode sessions have terminal output but no transcript reader. Recovering a running tmux session is separate from recovering its recorded history.

## The invariant

A checkpoint is the byte immediately **after the LF of the last accepted record**. The reader can get ahead of the checkpoint. A process that resumes at the saved byte must be able to read the entire next record.

For example, write these two records using an LF at the end of each line.

```jsonl
{"type":"one"}
{"type":"two"}
```

Each row occupies 15 bytes with its LF. If the first read ends seven bytes into the second row, the file position is 22. The durable offset is 15. Closing and reopening at 22 would lose the start of the second row. Reopening at 15 recovers it after the writer finishes.

| Reader state                              |   Read position | Durable offset |
| ----------------------------------------- | --------------: | -------------: |
| No data                                   |               0 |              0 |
| First line and part of the second         |              22 |             15 |
| Second line complete, transaction aborted | 15 after rewind |             15 |
| Second line committed                     |              30 |             30 |

## Reading and committing

1. [TranscriptTailer](transcriptTailer.ts) opens a file descriptor and reads up to 64 KiB at a time. It finds LF in raw bytes, retaining fragments between reads. A UTF-8 character may span writes or chunks. Decode only after finding the line ending.
2. The reader passes complete lines, the next byte offset and a versioned digest of the accepted byte prefix to a synchronous batch callback. An incomplete suffix never advances the digest. Blank or malformed complete rows can advance the offset without creating an event. Malformed content is never echoed to logs.
3. The session manager runs one SQLite transaction for the batch. It inserts transcript events and any linked token usage, then writes the checkpoint keyed by session and path. A write failure rolls back all three. The in-memory reader discards speculative bytes and retries from the last accepted offset.
4. The manager publishes events after commit. If the daemon dies after commit but before a notification, a subscriber can miss a live update. Consumers requiring durable history should reread the events endpoint on reconnect.

A synchronous read limits transient input buffers to a chunk plus any unfinished record. A single very long line can still consume memory proportional to its length. Backfills and digest validation also consume time on the daemon thread. Measure very large histories before relying on interactive latency during startup.

## Reopen and replacement

The existing `transcript_offsets.last_line_hash` column stores a **prefix** fingerprint tagged `prefix-sha256-v1:`. It includes every accepted byte, including the original line endings. The digest lets the reader distinguish an unchanged prefix from a different file of the same length. It makes no claim about who wrote the file. Reusing a stopped reader validates the prefix again, even if the same file grew while the reader was stopped.

- **Append** extends an incremental digest. The daemon avoids rescanning accepted bytes on every append.
- **Reopen or a new inode** checks the saved prefix in bounded blocks. An identical prefix keeps the checkpoint, even when the file has moved to a new inode. Buffered partial bytes are reread from the file.
- **Shrink or mismatch** below the committed boundary starts a new generation at byte zero. Existing database history remains. Identical records appearing again in a different generation can appear in history again. The reader cannot infer the identities of arbitrary records across rewrites.
- **Legacy offsets** without a known fingerprint are checked against the previous LF. An offset inside a line is moved back to the preceding complete boundary, then the reader records a fingerprint. A valid old offset cannot reveal an earlier skipped event, or establish that historical bytes remained unchanged before the first upgrade.

The contract assumes one writer appends to a file, or replaces it atomically. Rewriting existing bytes and growing the same inode between observations can look like an ordinary append. The reader cannot reconstruct deleted data or eliminate duplicate records supplied by the writer.

## Lifecycle and error handling

- The daemon combines `fs.watch` with a 100 ms idle poll. On macOS, coalesced file notifications can delay successive updates, so reads during a burst schedule a short 4 ms poll for up to 300 ms after progress. These are scheduling intervals, not delivery guarantees.
- A failed read or commit retries after 100 ms, doubling to a five-second maximum. Repeated failures are logged at most once every 30 seconds until a successful read. A final stop attempts one last read, even during cooldown.
- A second path notification prepares its reader before retiring the first. When rebinding the same file, the new reader takes over from the checkpoint. Draining both readers would replay an append.
- Normal stop and kill keep the reader attached through process termination. Natural exit and daemon detach also drain complete records before removing their watches. A final partial line remains uncommitted. A persistent error at shutdown requires a later successful reopen.

[TranscriptManager](transcriptManager.ts) is a separate reusable helper for consumers with an asynchronous numeric offset store. Its interval flushes offsets once per second and it also saves on stop. It cannot atomically commit an external consumer's event writes with that offset. The daemon uses the transactional session-manager path described above.

## Test the contract

```sh
bun test packages/daemon/src/sessions/transcriptCheckpoint.test.ts
bun test packages/daemon/src/sessions/transcriptTailer.test.ts packages/daemon/src/sessions/transcriptRecovery.test.ts
bun test packages/daemon/src/sessions/transcriptTailer.perf.test.ts packages/daemon/src/sessions/transcriptPerformance.test.ts
```

The [checkpoint suite](transcriptCheckpoint.test.ts) cuts a multibyte CRLF record at every byte boundary. It checks transactional rollback, legacy offsets, new inodes, recovery during retries, writer shutdown and repeated hook delivery. A [child process](../../../../test/transcriptCrash.fixture.ts) exits just before or just after a SQLite commit. A new connection must see each event exactly once for that append-only fixture and one 11-token usage row. This exercises process interruption. It does not simulate power loss, disk corruption or delivery to every browser.
