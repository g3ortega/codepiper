# Parallel runs and Git routes

[Compare approaches in parallel](../features/parallel-sessions.md) explains the feature. Replies have `Cache-Control: no-store`.

## Start a run

`POST /parallel`

```json
{
  "cwd": "/absolute/path/to/repository",
  "providers": ["codex", "opencode"],
  "label": "Rounding rules",
  "base": "HEAD"
}
```

| Field       | Value                                                                  |
| ----------- | ---------------------------------------------------------------------- |
| `cwd`       | Required. A folder in a Git repository                                 |
| `providers` | Required. Two to four provider IDs. You can repeat one                 |
| `label`     | Up to 80 characters. Defaults to the repository's folder name          |
| `base`      | A local branch, tag or commit. Defaults to `HEAD`                      |
| `models`    | [One entry for each provider](../features/models.md#in-a-parallel-run) |

Other fields are rejected. A run cannot carry a prompt, arguments or environment variables.

The daemon first checks the programs, the repository, the commit and the number of free sessions. It then saves the run, and only then creates worktrees.

| Status | Meaning                                                                                                 |
| ------ | ------------------------------------------------------------------------------------------------------- |
| `201`  | Every session was created                                                                               |
| `207`  | Some sessions were created. Read `group.members` and `failures`                                         |
| `400`  | Invalid request                                                                                         |
| `409`  | Too many sessions, or a repeated launch reference. The second has `runId`                               |
| `422`  | A program, the repository or the commit is missing                                                      |
| `500`  | No session started. With `group` and `failures`, the run was saved. With only `error`, nothing happened |

The reply has `group`, `failures` and `dirtySource`, which is `true` when the original folder had uncommitted changes. Each entry has an `index` that starts at 0 and never changes.

A launch can take two minutes. If the client disconnects, the launch continues, so read `GET /parallel` before you try again.

## Recover a launch

Send a new lowercase UUID v4 as `X-CodePiper-Launch-ID` with `POST /parallel`. The run then has it as `launchId`. A second request with the same reference returns `409` and the first `runId`, and starts nothing. The reference is free again if the first request failed its checks, or when the run is deleted.

Each entry of `slots` tells what happened to one terminal. Only an entry in `members` is a session.

| State         | Meaning                                                           |
| ------------- | ----------------------------------------------------------------- |
| `starting`    | The daemon is still starting it                                   |
| `started`     | The session was created. It may have stopped since                |
| `failed`      | It did not start. Git may already have made the worktree          |
| `interrupted` | The daemon stopped during the launch                              |
| `expired`     | Its history was deleted                                           |
| `unknown`     | An older version made the run and kept no record of this terminal |

A run disappears when the history of its last terminal is deleted. Its worktrees and branches stay.

## Inspect results

| Route                                                                      | Returns                                                               |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `GET /parallel`                                                            | `{ groups }`, newest first. Does not read worktrees                   |
| `GET /parallel/:id`                                                        | The run with changed files for each member, `overlaps` and `retained` |
| `GET /parallel/:id/diff?left=base&right=<checkout ID>&path=src%2Ftotal.ts` | The patch of one file. `left` can also be a checkout ID               |
| `GET /parallel/:id/report.zip`                                             | `review.json` and `summary.txt`                                       |

`slots[].checkout` is `available`, `missing` or `unverified`. `retained` has the terminals that did not start but left a worktree you can read. A member that could not be read has `error` in place of its files.

A patch has `left`, `right`, `path`, `patch`, `leftExists` and `rightExists`, which tell a missing file from an empty one. Errors: `400` for a bad path, `404` when no side has the file, `413` when it is too large, `415` for binary files and `422` when a worktree cannot be read.

## Single-session Git reads

[The reference](../../packages/site/src/content/docs/api/rest.mdx#git) lists the routes under `/sessions/:id/git`. Paths start at the root of the repository.

- `ref` can be a commit, `INDEX` for the staged version or `WORKING_TREE` for the file on disk.
- `diff-stat` with only `ref` compares a commit with its first parent. With `base` it compares from where the two split. Use the `originalRef` and `modifiedRef` it returns in later requests, because a branch can move.
- `log` returns 1 to 500 commits.
- `file` returns up to 2 MiB of text, and `415` for binary files. `file-raw` returns up to 50 MiB.
- When a session's own worktree was moved or replaced, these routes return `409`.
