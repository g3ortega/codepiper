# Session library

Open **Sessions** to find live work and saved history. Search runs across the whole list before it is split into pages. Waiting sessions appear first. Search a display name, ID, directory, provider, tag, project, parallel run label, requested model or effort. A search for `review` finds both `review` and `preview`. Select **review** in the **Tag** filter for an exact match. Status, provider, tag and search filters work together.

- Choose **Tags** on a session, enter names separated by commas and choose **Save tags**. For example, `release, needs review` adds two tags.
- To remove one tag, delete it from the field. To remove them all, choose **Clear tags** and then **Save tags**. **Cancel** or Escape discards a draft. If a save fails, the editor keeps the draft.
- Choose a tag on a row to filter by it. Choose it again to remove that filter. **Clear filters** shows the full list.

Tags belong to a session ID on the daemon. They survive renames, status changes, daemon restarts and resumes that reuse the same ID. A new session starts with no tags, even in the same directory. Tags do not extend retention. Deleting a session or cleaning up its history deletes its tags. Everyone who can read that daemon's session list can see them. Keep secrets out of tags.

## Keep history

Choose **Keep history** from a session’s menu. Use **Kept only** to find it again. A kept session survives automatic expiration until you choose **Stop keeping history…** and confirm. If the session is already past the cutoff, the next cleanup can remove it. This setting neither resets its age nor starts a terminal.

```sh
codepiper sessions --search sonnet
codepiper keep ID
codepiper sessions --kept --json
codepiper keep ID --off
```

A dashboard pin is local to the browser. A tag labels a record. Keeping a worktree protects files. Only **Keep history** protects this session's saved history on the daemon. See the [cleanup preview](../api/metrics-and-maintenance.md#keep-history-during-an-upgrade).

## API

Use the usual [daemon API](../api/README.md) transport and authentication. The paths below are for the local Unix socket. Prefix them with `/api` on the dashboard.

### List and search

`GET /sessions` keeps the existing `{ "sessions": [...] }` response and ordering. Each listed session has a `tags` array, empty when untagged. Runtime handles and other endpoints can omit it.

| Filter     | Match                                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `q`        | Literal substring of a display name, ID, directory, provider ID or name, tag, project path, parallel run label, requested model or effort. |
| `tag`      | One complete normalized tag.                                                                                                               |
| `provider` | One complete provider ID, such as `claude-code`.                                                                                           |
| `status`   | One complete status, such as `RUNNING`, `NEEDS_INPUT` or `STOPPED`.                                                                        |
| `kept`     | Use `1` once to select protected history. Omit to include both kinds.                                                                      |

Matching is case-insensitive. Blank text filters are ignored. Supply each filter at most once and use at most 256 UTF-16 code units for a value. The tag filter also follows the tag rules below. Repeated or oversized filters and invalid tags return `400`. A valid query without matches returns `200` with an empty list.

```http
GET /sessions?q=checkout&tag=needs%20review&provider=codex&status=STOPPED
```

The daemon applies filters after merging live and saved sessions. A live session's current state takes precedence over the stored snapshot. Default names such as `checkout [2]` are numbered across the full library. Search leaves terminal output, transcript content and other metadata out of the match.

### Keep or release a record

Send `{"kept":true}` or `{"kept":false}` to `PUT /sessions/:id/keep`. The response confirms `kept`. Setting the current value again is safe. Invalid bodies return `400`, missing sessions `404`. A changed value sends `session_keep_updated` with `sessionId` and `kept` on the `sessions` topic. A keep belongs to the session ID in `session_keeps`. Replacing its tags leaves this relationship alone.

### Replace tags

```http
PUT /sessions/abc-123/tags
Content-Type: application/json

{"tags":[" Release ","Needs   Review","release"]}
```

A successful save returns `200` with `{"tags":["release","needs review"]}`. Send `{"tags":[]}` to clear the set. Each request replaces the full set atomically. When two clients edit the same session, the last successful replacement wins.

- Submit at most 12 strings, counting duplicates. Each normalized tag can contain up to 32 Unicode code points.
- The daemon trims and collapses whitespace, converts to lowercase, normalizes to Unicode NFC and keeps the first occurrence of each tag in the supplied order.
- Empty or invisible-only labels, commas, control characters, bidirectional control marks and unpaired surrogates are invalid. Malformed JSON or invalid tags return `400`. A missing session returns `404`. Neither changes saved tags.

After a successful write, subscribers to the `sessions` WebSocket topic receive a `session_tags_updated` message with `sessionId` and `tags`. Other lifecycle messages can omit tags. Clients should preserve the current tags when handling them and read `GET /sessions` for a fresh snapshot.

## Storage and verification

Opening an existing database adds the `session_tags` table with a cascading foreign key to `sessions`. Tag edits leave runtime metadata and session timestamps unchanged. The list reads all tag assignments in one query. Filtering happens in memory so that live and stored sessions use the same rules as the dashboard.

Run the focused tests from the repository root. They use temporary or in-memory databases, a local socket and fictional sessions.

```sh
bun test packages/core/src/sessionLibrary.test.ts \
  packages/daemon/src/db/sessionTags.test.ts \
  packages/daemon/src/api/sessionLibraryRoutes.test.ts \
  packages/web/src/lib/sessionLibrary.test.ts
```
