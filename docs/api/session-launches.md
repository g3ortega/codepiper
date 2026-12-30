# Launch references

If a reply to `POST /sessions` is lost, repeating the request can start a second terminal. To avoid that, send a new lowercase UUID v4 with each launch and keep it.

```http
POST /api/sessions HTTP/1.1
Content-Type: application/json
X-CodePiper-Launch-ID: cf61cfe6-cebf-4eeb-8761-1cc8f819b50f

{"provider":"codex","cwd":"/projects/example"}
```

Then read `GET /session-launches/:launchId`.

```json
{
  "launch": {
    "launchId": "cf61cfe6-cebf-4eeb-8761-1cc8f819b50f",
    "state": "registered",
    "sessionId": "8a31467c-02c9-47ef-9e4e-72d6552cf960"
  }
}
```

| State         | What to do                                                                    |
| ------------- | ----------------------------------------------------------------------------- |
| `starting`    | Wait and check again. Disconnecting does not cancel a launch                  |
| `registered`  | Use `sessionId`. The session may have stopped since                           |
| `failed`      | No session was created. Look for a worktree left on disk before you try again |
| `interrupted` | The daemon stopped during the launch. Check terminals and worktrees first     |

## Statuses

- `400` on lookup: not a lowercase UUID v4.
- `404` on lookup: unknown, deleted, or not received yet. A release before 0.3 ignores the header, so also check your sessions.
- `409` on `POST` with a `launch` field: this reference was used before. Nothing new started, even if you changed the options.
- `500` on `POST`: look up the reference to see whether the session was created.

A request that fails its first checks, such as a folder that does not exist, leaves the reference unused.

## Lifetime

The daemon stores the two IDs, a failure flag and a time, without paths or prompts. Deleting the session deletes its reference. References of failed launches follow [`CODEPIPER_RETENTION_HOURS`](metrics-and-maintenance.md#history-cleanup). After that, the same reference can start a session again.

[Parallel runs](parallel.md#recover-a-launch) use the same header with their own list of references.
