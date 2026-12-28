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

The daemon checks the request, required programs, repository, base commit and available session capacity first. Once those checks pass it saves one run ID and one planned checkout ID per position in SQLite, in a single transaction. Only then can Git create a worktree. The daemon records whether an attempt failed without saving the request body or provider error. The launch response contains `group`, `failures` and `dirtySource`.

For `POST /parallel` and `POST /sessions` only, the Unix socket and authenticated HTTP server set [Bun’s per-request idle timeout](https://bun.com/docs/runtime/http/server#idletimeout) to 135 seconds. Worktree creation can take up to 120 seconds. Browsers stop waiting for a parallel launch after 90 seconds and for a single launch after 45 seconds. A disconnected client does not cancel a launch in progress. Check the run or session list before retrying.

The group includes `id`, `createdAt`, `label`, `repoRoot`, `baseCommit`, the ordered `providers` array, `slots` and `members`. Each member carries the session `id`, zero-based original `index`, `provider`, `branch`, `cwd` and current session `status`. Failures carry the intended `index`, `branch` and `cwd`. Positions remain stable when some members are absent.

| Status | Meaning                                                                                                                                                                                                                                                            |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 201    | All requested sessions were created. A running terminal can still be waiting for provider input.                                                                                                                                                                   |
| 207    | Some sessions started. Inspect both arrays. The CLI prints the result and exits nonzero.                                                                                                                                                                           |
| 400    | Invalid or unsupported request.                                                                                                                                                                                                                                    |
| 409    | The daemon cannot fit this run, or the launch reference is already recorded. A duplicate includes the original `runId`.                                                                                                                                            |
| 422    | Local prerequisites, repository or requested commit unavailable.                                                                                                                                                                                                   |
| 500    | If every terminal failed, the response includes `error`, the recorded `group` with no members, `failures` and `dirtySource`. The CLI prints this result and exits nonzero. If the initial SQLite transaction fails, no launch occurs and only `error` is returned. |

## Recover a launch

A client can send a fresh lowercase UUID v4 as `X-CodePiper-Launch-ID` on `POST /parallel`. The header is optional. The daemon still chooses the run ID, branch names and checkout paths. It stores the reference in the same SQLite transaction as the planned positions. A rejected preflight leaves the reference available. A recorded run includes its `launchId` in the launch result, list and comparison, including if every terminal failed.

A repeat with the same reference and a valid request returns `409` with `error` and the original `runId`, even while the first request is running, when parameters differ or after the daemon restarts. Use that ID to read the run. The server never replays a cached success response. The reference expires with the last position in the run. Older daemons can ignore this header. A new reference or a request without one asks for new work.

The web form records only the reference in its URL while waiting. **Check run history** matches the full reference, even if several runs have the same label. A reload also checks history. If a browser lacks `crypto.randomUUID` or a daemon omits the reference, inspect recent runs manually. The form never resubmits on its own.

Each new launch requests new terminals. After an interrupted response, check `GET /parallel` or `codepiper parallel list` before trying again. Use `GET /parallel/:id` or `codepiper parallel show <run-id>` to inspect the recorded attempt. Reads never launch a provider, send input or modify a checkout.

A slot contains `index`, `provider` and `state`. Where known, it includes the intended `branch`, `cwd` and checkout `id`. Only a matching row in `members` represents a terminal. Use the session status there to tell whether a started terminal is still running.

| Slot state    | Meaning                                                                                                                          |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `starting`    | The current daemon is still launching this position. Refresh after launch finishes.                                              |
| `started`     | The session was registered. Its history is still present, including after a stop.                                                |
| `failed`      | The launcher reported failure. Git may already have created the worktree.                                                        |
| `interrupted` | A reservation survives a restart with neither a session nor a recorded failure. Check the worktree and tmux before trying again. |
| `expired`     | This position's record expired. Only the original position and provider remain while a sibling is retained.                      |
| `unknown`     | A run created before launch recording has a gap. Its original outcome cannot be established.                                     |

The [session retention policy](metrics-and-maintenance.md) also applies to attempted launches. A registered position expires with its session, including existing workflow protections. Failed positions age from failure and interrupted positions from reservation. Eligible attempts are pruned at startup and during configured maintenance passes. The periodic limit applies separately to sessionless attempts. A zero retention setting disables both automatic cleanups. Reading a run never extends retention. When the final position expires the run disappears. Git worktrees and branches stay on disk.

## Inspect results

| Method and path                                                          | Result                                                                  |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| `GET /parallel`                                                          | `{ groups }` ordered by newest run first. Does not traverse worktrees.  |
| `GET /parallel/:id`                                                      | Group with `capturedAt`, `overlaps`, reviewed `members` and `retained`. |
| `GET /parallel/:id/diff?left=base&right=CHECKOUT_ID&path=src%2Ftotal.ts` | A unified text patch for one tracked path.                              |
| `GET /parallel/:id/report.zip`                                           | A fresh ZIP attachment with `review.json` and `summary.txt`.            |

Run details include `slots[].checkout` for recorded positions after launch. An `available` checkout matched the planned canonical path, the repository's registered worktree and shared Git directory. A sessionless checkout must also be on its intended branch. A `missing` path could not be found. An `unverified` path failed another check, such as a moved checkout, changed repository or symlink. Unverified and missing checkouts cannot be compared. The run list omits this flag and performs no Git reads.

A failed or interrupted slot with a verified checkout appears in `retained`. These entries support file comparisons with the same fields as a member except for session `status`. They have no terminal or session history links. Overlaps include verified retained checkouts. The ZIP lists slot states and retained changes without including private checkout IDs, absolute directories, run labels, provider diagnostics, source text or terminal output. Filenames may be sensitive.

A comparison includes a member's current commit, branch, tracked files and untracked names. Tracked records include `path`, `status`, `additions`, `deletions` and optional `origPath` and `binary`. The comparison covers the net difference from the fixed commit through the current working files. Overlaps pair a path with the original candidate indices. A member can return `error` instead of results, for example when its checkout is missing or exceeds 2,000 paths.

For a patch, supply the target checkout ID from `members` or `retained` and a URL-encoded repository-relative path. The left side defaults to `base` or accepts a different checkout ID in the same run. The daemon verifies both checkouts again on each read. The CLI takes one-based positions, even when a lower-numbered slot is unavailable. The result has `left`, `right`, `path`, `patch`, `leftExists` and `rightExists`. Use the existence flags to distinguish a missing file from an empty file. Text is limited to 256 KiB per side with a 4,000-line edit limit. Comparison never merges changes.

An unknown or expired run returns 404. Patch errors include 400 for invalid paths or missing parameters, 404 for an absent tracked file or unavailable pair, 413 for an oversized comparison, 415 for binary or invalid UTF-8 and 422 when a checkout cannot be read.

## Single-session Git reads

Use `/sessions/:id/git` as a prefix. All paths are relative to the repository root. Use `URLSearchParams` to preserve spaces, Unicode and literal punctuation. See [review workflows](../features/review.md).

- `GET /status` returns staged and working status separately, including untracked files and rename origins.
- `GET /branches` and `GET /log?limit=50` list branch and commit options. The limit must be an integer from 1 to 500.
- `GET /diff-stat?ref=HEAD` compares a commit to its first parent. The original ref is null on a root commit. Add `base=main` to compare from the merge base of two revisions. `ref` defaults to HEAD when supplying `base`. The result includes `files`, `originalRef` and `modifiedRef`. Use those resolved hashes for subsequent reads. Unrelated or unavailable revisions return 422.
- `GET /file?ref=INDEX&path=src%2Ftotal.ts` returns text and `GET /file-raw` returns bytes. Use a commit, `INDEX` or `WORKING_TREE`. Reads preserve whitespace and line endings. Text is limited to 2 MiB, raw files to 50 MiB. A missing file returns 404, an oversized file returns 413 and binary text requests return 415.
- `POST /stage` and `POST /unstage` take a JSON object with a nonempty `paths` array. Each entry is a literal path.

`POST /sessions/validate-git` accepts `cwd` and the worktree options as top-level fields. A valid new branch response includes the resolved `baseCommit`. The CLI pins that value on `start --validate`. The validation endpoint alone does not create a session.

`POST /sessions` accepts an optional `worktree` object with `branch` and `createBranch`. For a new branch add `startPoint` to select the initial commit. Specify `keep: true` to preserve a clean checkout on stop and kill. Parallel sessions always request retention. The daemon also [keeps a shared single-session directory](../features/parallel-sessions.md) when another known session uses it. Existing startup and periodic session history cleanup still apply.
