# Compare approaches in parallel

[Parallel sessions](../../packages/site/src/content/docs/guides/parallel-sessions.mdx) in the guide shows how to start a run and compare it. This page has the details behind that, and the worktree rules.

`bun run test:parallel-smoke` runs the whole flow in a throwaway repository with plain shells, without starting a model.

## Read a comparison

- Counts compare the starting commit with the files on disk now, staged or not. An edit that was later undone does not show.
- New files show only their name until you stage them. Ignored files do not appear.
- Two terminals that changed the same file may have made the same change. CodePiper does not look for conflicts, choose a result or merge.
- Files are read when you ask. Choose **Refresh** after a terminal writes.
- Letters A to D in the dashboard are numbers 1 to 4 in the CLI. They never move, even when a terminal fails.

Each checkout can list 2,000 changed and new files. A text comparison takes up to 256 KiB on each side. Use Git directly for more, and for binary files or submodules.

The report ZIP has file names, branch names, commits and counts. It leaves out folders, the run name, source text and your notes. Check the file names before you share it.

## When a terminal does not start

The others keep running. Look for **Checkout retained** on the one that failed: Git may have made the worktree before the failure, and you can still compare its files. Check `git worktree list` before you start again.

**Reuse setup** fills the form with the same repository, commit, name and providers. It starts a new worktree for every terminal, not only for the one that failed.

### Find a launch after losing the reply

**Check run history** looks up this exact attempt, also after a reload. From another tab, use [**Find launch**](session-launch.md#check-from-another-tab-or-device). From the CLI, make a reference first.

```sh
reference=$(bun -e 'console.log(crypto.randomUUID())')
codepiper parallel start -p codex -p opencode --launch-id "$reference"
codepiper parallel list --launch-id "$reference"
```

The command can fail while some terminals started. Read the run with `codepiper parallel show <run-id>`.

## Recovery and cleanup

The worktrees of a run are in `<repo>-worktrees`, beside your repository. They stay on disk when you stop or delete the sessions. They share branches, Git settings and hooks with your repository, and nothing isolates them from the rest of the machine.

To find them when the run's history is gone, open **Find checkouts**, enter the repository and choose **Inspect worktrees**. The list can also hold worktrees that are in use. [What the states mean](../api/retained-worktrees.md)

Before you remove one, stop its session, run `git -C /path/to/checkout status --ignored`, and check that a branch you keep has its commits. Then run `git worktree remove /path/to/checkout` from the original repository. Do not use `--force` to get past uncommitted files. The branch stays until you delete it.

## One session in a worktree

`codepiper start --worktree` makes a branch and a worktree for one session. `--create-branch <name>` names the branch, `--base <ref>` sets where it starts, and `--branch <name>` uses an existing one.

When you stop the session, CodePiper removes the worktree only if it is clean and no other session of this daemon started in it. A file that Git was told to skip (`skip-worktree` or `assume-unchanged`) keeps the worktree. It cannot see an editor, another daemon or a shell that moved there later. Add `--keep-worktree` if something else uses the folder.
