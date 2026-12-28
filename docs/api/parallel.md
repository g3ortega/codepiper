# Parallel runs and Git review API

Use the daemon's Unix socket for the paths here. HTTP clients prefix them with `/api` and authenticate as for sessions. CLI and browser clients share the same run IDs. [Operator guide](../features/parallel-sessions.md).

## Start a run

`POST /parallel` takes a JSON object. The example needs both named binaries on the daemon's PATH, tmux, Git and an existing local commit.

```json
{
  "cwd": "/absolute/path/to/repository",
  "providers": ["codex", "opencode"],
  "label": "Rounding rules",
  "base": "HEAD"
}
```

`cwd` and `providers` are required. Choose two to four entries in order from `claude-code`, `codex` and `opencode`. Repeats are valid. `label` is optional, up to 80 characters, and defaults to the repository's directory name. `base` is a single local revision and defaults to HEAD. Unknown fields are rejected. Launch does not accept input, raw command arguments, environment overrides or trust decisions.

A successful response has `group`, `failures` and `dirtySource`. The group includes `id`, `createdAt`, `label`, `repoRoot`, `baseCommit`, the ordered `providers` array and `members`. Each member carries the session `id`, zero-based original `index`, `provider`, `branch`, `cwd` and `status`. Failures carry the intended `index`, `branch` and `cwd`. Indices remain stable when some members are absent.

| Status | Meaning                                                                                                      |
| ------ | ------------------------------------------------------------------------------------------------------------ |
| 201    | All requested sessions were created. A running terminal can still be waiting for provider input.             |
| 207    | Some sessions started. Inspect both arrays. The CLI returns a nonzero exit status after printing the result. |
| 400    | Invalid or unsupported request.                                                                              |
| 409    | Session capacity is insufficient for the run.                                                                |
| 422    | Local prerequisites, repository or requested commit unavailable.                                             |
| 500    | No session could be created. Check the returned paths and `git worktree list`.                               |

A launch is not idempotent. If a response is interrupted, check the run list and Git worktrees before repeating the request. Opening a run does not store a second copy of session state. Membership comes from the retained sessions' metadata.

## Inspect results

| Method and path                                                         | Result                                                                 |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `GET /parallel`                                                         | `{ groups }` ordered by newest run first. Does not traverse worktrees. |
| `GET /parallel/:id`                                                     | Group with `capturedAt`, `overlaps` and per-member results.            |
| `GET /parallel/:id/diff?left=base&right=SESSION_ID&path=src%2Ftotal.ts` | A unified text patch for one tracked path.                             |
| `GET /parallel/:id/report.zip`                                          | A fresh ZIP attachment with `review.json` and `summary.txt`.           |

A comparison includes a member's current commit, branch, tracked files and untracked names. Tracked records include `path`, `status`, `additions`, `deletions` and optional `origPath` and `binary`. The comparison covers the net difference from the fixed commit through the current working files. Overlaps pair a path with the original candidate indices. A member can return `error` instead of results, for example when its checkout is missing or exceeds 2,000 paths. Exports exclude absolute paths, labels, file contents and terminal output. They contain filenames, which may be sensitive.

For a patch, supply the target session ID and a URL-encoded repository-relative path. The left side defaults to `base` or accepts a different session ID in the same run. Use the member IDs here even when the UI displays letters. The result has `left`, `right`, `path`, `patch`, `leftExists` and `rightExists`. Use the existence flags to distinguish a missing file from an empty file. Text is limited to 256 KiB per side with a 4,000-line edit limit. A patch is for review, not an automatic merge.

An unknown or expired run returns 404. Patch errors include 400 for invalid paths or missing parameters, 404 for an absent tracked file or unavailable pair, 413 for an oversized comparison, 415 for binary or invalid UTF-8 and 422 when a checkout cannot be read.

## Single-session Git reads

Use `/sessions/:id/git` as a prefix. All paths are relative to the repository root. Use `URLSearchParams` to preserve spaces, Unicode and literal punctuation. See [review workflows](../features/review.md).

- `GET /status` returns staged and working status separately, including untracked files and rename origins.
- `GET /branches` and `GET /log?limit=50` list branch and commit options. The limit must be an integer from 1 to 500.
- `GET /diff-stat?ref=HEAD` compares a commit to its first parent. The original ref is null on a root commit. Add `base=main` to compare from the merge base of two revisions. `ref` defaults to HEAD when supplying `base`. The result includes `files`, `originalRef` and `modifiedRef`. Use those resolved hashes for subsequent reads. Unrelated or unavailable revisions return 422.
- `GET /file?ref=INDEX&path=src%2Ftotal.ts` returns text and `GET /file-raw` returns bytes. Use a commit, `INDEX` or `WORKING_TREE`. Reads preserve whitespace and line endings. Text is limited to 2 MiB, raw files to 50 MiB. A missing file returns 404, an oversized file returns 413 and binary text requests return 415.
- `POST /stage` and `POST /unstage` take a JSON object with a nonempty `paths` array. Each entry is a literal path.

`POST /sessions/validate-git` accepts `cwd` and the worktree options as top-level fields. A valid new branch response includes the resolved `baseCommit`. The CLI pins that value on `start --validate`. The validation endpoint alone does not create a session.

`POST /sessions` accepts an optional `worktree` object with `branch` and `createBranch`. For a new branch add `startPoint` to select the initial commit. Specify `keep: true` to preserve a clean checkout on stop and kill. Parallel sessions always request retention. Existing startup and periodic session history cleanup still apply.
