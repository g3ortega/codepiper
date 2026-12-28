# Inspect retained Git worktrees

Use `POST /git/retained-worktrees` on the daemon socket, or authenticate and send `POST /api/git/retained-worktrees` over HTTP. This is an explicit, read-only check of one source repository. It works after [session retention](metrics-and-maintenance.md) removes the final record of a [parallel run](parallel.md).

Send a JSON object with one field. Use an absolute directory on the daemon machine. A subdirectory of the source checkout is valid.

```json
{ "cwd": "/projects/ledger" }
```

The daemon reads the repository's registered worktrees from Git. It includes only paths matching the sibling directory layout `<source-name>-worktrees/<lowercase UUID v4>`. It never searches neighboring directories or uses a branch name to infer ownership. The list can include live worktrees, older worktrees and independently created checkouts with the same layout. It does not create, restore, extend or delete any session, run, branch or checkout.

## Response

A successful response has HTTP status 200 and `Cache-Control: no-store`. This example shows a checkout whose user switched branches after launch.

```json
{
  "repoRoot": "/projects/ledger",
  "truncated": false,
  "worktrees": [
    {
      "cwd": "/projects/ledger-worktrees/4114af5a-ff2d-43ce-b9cb-7ade16afd491",
      "state": "verified",
      "branch": "rounding-fix",
      "head": "3333333333333333333333333333333333333333",
      "counts": { "tracked": 2, "untracked": 1, "ignored": 1 }
    }
  ]
}
```

| State        | Meaning                                                                                                                                                              |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `verified`   | The directory, registered path, checkout root, current branch and shared Git directory matched. `head` is the commit ID. `branch` is `HEAD` for a detached checkout. |
| `missing`    | Git still lists the path, but the directory was absent.                                                                                                              |
| `unverified` | The path, registration or repository identity failed a check. This includes redirected paths and prunable registrations whose directory still exists.                |
| `unknown`    | An incomplete read, time limit or unavailable HEAD prevented verification.                                                                                           |

Only verified entries include Git details. The optional `counts` object summarizes Git status against the current HEAD. `tracked` counts changed tracked entries once each, including staged or unstaged edits. Git may group directories in `untracked` and `ignored`. If status fails, reports warnings or exceeds 512 KiB, counts are omitted. Missing counts mean the change totals are unknown. Zero counts alone never establish that a checkout is safe to remove.

No individual filenames, file contents, terminal output or launch records appear in the response. Paths and branches may still be sensitive. Reads happen independently. Refresh after making changes.

## Limits and errors

Inspection considers the first 32 matching registrations in Git's order, checking up to four worktrees concurrently. The Git commands share a seven-second deadline. `truncated` is true when more candidates exist or the inspection deadline expires after the registry is available. There is no pagination. Run `git worktree list` from the source repository to see the full registry, including moved checkouts outside the expected layout. A complete empty result means Git listed no matching paths.

Malformed input, extra fields, relative paths, control characters, `..` components or paths longer than 4,096 characters return 400. A source repository or registry that cannot be read returns 422. Both use a JSON `error` string.

## Git routes for existing sessions

The [session Git routes](parallel.md#single-session-git-reads) verify a managed checkout on every request, including stage and unstage. A missing, replaced or unverifiable worktree returns 409. Use the original source repository to inspect its current registrations. Changing branches within the same registered worktree remains supported. Ordinary sessions opened in a nested directory continue to use the enclosing repository root.
