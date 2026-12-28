# Recover a session launch

Use a launch reference when a lost reply could lead to a second terminal or provider fork. Generate a fresh lowercase UUID v4 for each intentional launch and save it before sending `POST /sessions`. The same header works for a new session and for a request with `providerResume.mode` set to `resume` or `fork`.

```http
POST /api/sessions HTTP/1.1
Content-Type: application/json
X-CodePiper-Launch-ID: cf61cfe6-cebf-4eeb-8761-1cc8f819b50f

{"provider":"codex","cwd":"/projects/example"}
```

Use the usual [HTTP authentication](README.md#authentication). On the daemon's Unix socket, omit the `/api` prefix. A successful POST still returns `201` with `{ "session": ... }`. Omitting the header preserves the original launch behavior. A reference in the JSON body has no effect.

## Check a lost reply

Call `GET /session-launches/:launchId` with the reference you saved. This read-only lookup returns `200` with `Cache-Control: no-store` and the current record.

```json
{
  "launch": {
    "launchId": "cf61cfe6-cebf-4eeb-8761-1cc8f819b50f",
    "state": "registered",
    "sessionId": "8a31467c-02c9-47ef-9e4e-72d6552cf960"
  }
}
```

| State         | What to do                                                                                                                                        |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `starting`    | The daemon is still working. Check again after a short wait. Disconnecting does not cancel startup.                                               |
| `registered`  | Use the returned `sessionId` with `GET /sessions/:id` to check the session's current status. Stopped and crashed sessions can also be registered. |
| `failed`      | Startup failed before the daemon registered a session. Check for any worktree left behind before choosing to start again.                         |
| `interrupted` | The daemon found an unfinished reservation after restart. Inspect existing terminals and worktrees before deciding whether to launch again.       |

Only `registered` includes a session ID. The stored session takes precedence even if the daemon crashed or an error occurred immediately after registration. Neither lookup nor restart replays the launch.

A malformed reference returns `400`. An unknown, deleted or expired reference returns `404` on lookup. Older daemons can ignore the header and return `404` for the entire route. A lookup can also arrive before reservation. If the outcome is unclear, check the session list and local terminals before starting another session. Avoid automatic retries.

## Duplicate requests and retention

The daemon checks the launch request, available session capacity and working directory before reserving a reference. Invalid requests, a missing environment set (`404`), a full daemon (`409` without a launch) and an inaccessible directory (`422`) leave a fresh reference unused. A blank header is invalid. Once reserved, the reference prevents a second launch while the record exists, including during startup or after restart. A duplicate POST with a valid provider and path format returns `409` with `{ "error": "...", "launch": ... }`, even if launch options changed. If a POST returns `500`, check the reference to determine whether registration succeeded.

The daemon chooses the session ID and saves the reference before creating a worktree or terminal. The mapping contains only the two IDs, a failure flag and a timestamp. It stores no paths, prompts, environment variables, provider conversation IDs or diagnostics. Existing session history follows its own storage rules. [Parallel runs](parallel.md#recover-a-launch) have a separate reference namespace. Restarting an existing session with `POST /sessions/:id/resume` also follows its existing rules.

Deleting a session removes its reference in the same transaction. [Session cleanup](metrics-and-maintenance.md) protects active launches. Failed attempts age from failure and interrupted attempts from reservation. Each scheduled pass applies its limit separately to those sessionless attempts. Reads do not extend retention. Setting `CODEPIPER_RETENTION_HOURS=0` disables automatic expiry. Once a record disappears, the daemon can accept its reference again.
