# List worktrees left on disk

`POST /git/retained-worktrees` lists the worktrees that CodePiper made for a repository and that are still there. It works after the history of a [parallel run](parallel.md) is gone, and it changes nothing.

```json
{ "cwd": "/projects/ledger" }
```

`cwd` is an absolute path in the repository. The daemon asks Git for its worktrees and returns those in `<repo>-worktrees/<UUID>`. The list can include worktrees that are in use, or that you made there yourself.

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

| State        | Meaning                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------ |
| `verified`   | The folder is this repository's worktree. `branch` is `HEAD` when no branch is checked out |
| `missing`    | Git lists it, but the folder is gone                                                       |
| `unverified` | The folder exists but is not the worktree that Git lists, for example after a move         |
| `unknown`    | Git did not answer in time, or could not read it                                           |

`counts` is missing when Git could not count the changes, which does not mean zero. Git can count a whole folder as one. Zero alone does not make a worktree safe to remove, because its commits may be on no other branch.

The daemon checks the first 32 worktrees and stops after seven seconds. `truncated` is `true` when there are more. `git worktree list` shows them all.

An invalid path returns `400`. A folder that Git cannot read returns `422`.
