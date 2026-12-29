# Session history route

`POST /sessions/:id/history` reads one Claude Code session. The search text is in the body, so it does not end up in URLs or logs. [The reference](../../packages/site/src/content/docs/api/rest.mdx#search-session-history) lists the fields.

```json
{ "view": "logs", "role": "assistant", "q": "retry budget", "limit": 1 }
```

```json
{
  "entries": [
    {
      "id": 184,
      "timestamp": "2026-02-19T14:00:00.000Z",
      "source": "transcript",
      "type": "assistant",
      "role": "assistant",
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

- With `logs`, a search covers message text, tool names with their command or file, and tool results, but not thinking or the rest of a tool's input. With `events`, it covers the event type and the payload.
- Claude Code adds reminders between `<system-reminder>` tags on lines of their own. `logs` leaves them out, except in the assistant's text. `events` has the whole row.
- `role` says who wrote the text: `user`, `assistant`, `tool` for tool output, or `system`. `type` is the stored type, and Claude Code stores tool output as `user`.
- `tokens` appears once per reply, although a reply can have several entries. `cached` is the input that was read from or written to the cache.
- A search ignores case and accents. One space also finds a line break.
- `text` has at most 8,192 characters around the match. When `clippedStart` or `clippedEnd` is `true`, it is not the whole entry, so do not parse it as JSON. `GET /sessions/:id/events` returns whole events.

## Follow the cursors

Entries come newest first, by ID. Send one cursor at most.

| To                      | Send                                                                     |
| ----------------------- | ------------------------------------------------------------------------ |
| Read the newest entries | No cursor                                                                |
| Go back                 | The last `older` as `before`, with the same filters                      |
| Go forward              | An ID as `after`, or `0` for the start. Then the last `newer` as `after` |
| Read around an entry    | Its ID as `around`, without filters                                      |
| Check for new entries   | The last `head` as `after`                                               |

One request reads at most 1,000 rows or 4 MiB. A page can therefore be empty and still have a cursor. Continue until it is `null`.

| Status | Reason                                   |
| ------ | ---------------------------------------- |
| `400`  | Invalid field                            |
| `404`  | No such session or entry                 |
| `422`  | The provider has no history of this kind |
