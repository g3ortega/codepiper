# Read session history

`POST /sessions/:id/history` reads one session without modifying it. Send filters in a JSON body so the search text stays out of request URLs. Use the usual [authentication](README.md#authentication) and add `/api` for HTTP access through the dashboard.

```http
POST /api/sessions/abc-123/history HTTP/1.1
Content-Type: application/json

{"view":"logs","role":"assistant","q":"retry budget","limit":1}
```

```json
{
  "entries": [
    {
      "id": 184,
      "timestamp": "2026-02-19T14:00:00.000Z",
      "source": "transcript",
      "type": "assistant",
      "text": "The retry budget is three attempts.",
      "clippedStart": false,
      "clippedEnd": false,
      "tokens": { "prompt": 20, "completion": 8 }
    }
  ],
  "older": 184,
  "newer": null,
  "scanned": 3,
  "head": 186
}
```

## Choose a view

- `"view":"logs"` searches transcript text. Optional `role` accepts `user`, `assistant` or `system`. Tool calls contribute their names and tool results contribute text. Metadata and thinking blocks are skipped. `model` and `tokens` appear when available.
- `"view":"events"` searches the event type and serialized payload. Optional `source` accepts `hook`, `pty`, `transcript` or `statusline`.
- Both views accept `q`, a literal case-insensitive substring of up to 256 UTF-16 code units. Text uses Unicode NFC. `limit` defaults to 25 and accepts 1 through 50.

`text` contains at most 8,192 UTF-16 code units. A long match includes nearby text. Check both clipping flags before treating an event as complete JSON. The existing `GET /sessions/:id/events` route still returns full events. A malformed stored payload appears as an empty object on that older route so the rest of the page remains readable.

## Follow the cursors

Results are always newest first by event ID. Timestamps may be equal. Supply at most one cursor.

| Goal                      | Request                                                                                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Start at the newest entry | Omit the cursor.                                                                                                                           |
| Continue backward         | Pass the previous `older` value as `before`, keeping the filters.                                                                          |
| Read forward              | Pass `after` with an exclusive event ID, or `0` for the start. While `newer` has a value, send it as the next `after`.                     |
| Read surrounding entries  | Send `around` with an exact event ID and omit all filters. Use `older` and `newer` to continue in either direction.                        |
| Poll for changes          | After reaching the newest page, save `head` and use it as `after` on the next poll. When paging backward, keep the original poll position. |

`scanned` counts rows examined, including skipped metadata. The daemon uses the session and ID index and stops after 256 rows or the row that takes the scan to 1 MiB of payloads. A page can be empty and still have a cursor. Continue until the relevant cursor is `null`. `head` is the newest stored event ID in this session, or `0` before the first event.

Responses use `Cache-Control: no-store`. Invalid options return `400`. A missing session or context entry returns `404`. An unsupported provider and view combination returns `422`.
