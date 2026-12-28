# Compare approaches in parallel

Use this workflow to try the same change with different tools or ask two instances of the same provider to explore different designs. A run starts two to four terminals. Each gets a new local branch and a separate checkout at one fixed commit. Uncommitted and untracked files in the original directory stay there.

This feature requires the development checkout, Bun 1.5 or later, Git, tmux and a daemon running on the machine that holds the repository. The registry release 0.2.1 predates it. [Install from source](../../README.md#install-from-source-development-checkout).

## First try

With the daemon running, use the dashboard's **Parallel sessions** page or run these commands from the CodePiper source tree. Substitute an absolute project directory that has at least one commit.

```sh
bun run cli doctor
bun run cli parallel start -d /path/to/project -p codex -p opencode --label "Rounding rules"
bun run cli parallel list
```

You can repeat `-p codex` or add `-p claude-code`. Supply `--base main`, a local tag or a commit if you want a starting point other than HEAD. Git must be able to resolve it locally. There is no fetch step. The UI letters A through D correspond to CLI numbers 1 through 4.

1. Open each terminal, check the project path and answer the provider's own trust or login questions. Enter a task separately in each terminal. A run does not send a shared prompt, submit keys or approve project trust. Existing provider settings and CodePiper policies still apply. Multiple provider sessions may incur charges.
2. Use **Switch sessions** or [the keyboard switcher](session-switcher.md) to visit a terminal that needs attention. The link under a run member returns to the comparison.
3. In the comparison, choose **Refresh** after the tools write files. Shared paths sort first. Select a tracked file to compare any two terminals or use the starting commit on the left. **Working changes** opens the candidate's Git panel. **Review commits** opens the branch comparison when the current commit differs from the starting commit.
4. [Collect review notes](review.md) per session. **Continue review** on the dashboard takes you back to your notes, marks and paused draft. Check the prompt before copying and send it explicitly to the intended terminal. Reloading or leaving the signed-in tab loses these drafts.
5. Stop each terminal when done. The Git checkouts remain available for testing and manual integration.

To try the mechanics without starting a model, run `bun run test:parallel-smoke`. It creates a disposable repository, launches four shell stand-ins, checks the original panes after an abrupt daemon exit, then verifies the stopped comparison after a clean restart. It also forces a failure before Git creates a checkout and one immediately afterward. The resulting CLI comparison must still find the retained files. The test removes its disposable repository and terminals.

## Compare in the CLI

Use the full run ID from the launch or list output. The left side defaults to the starting commit.

```sh
bun run cli parallel show "$RUN"
bun run cli parallel diff "$RUN" --right 1 --path 'src/total amount.ts'
bun run cli parallel diff "$RUN" --left 1 --right 2 --path 'src/total amount.ts'
bun run cli parallel report "$RUN" --out rounding-review.zip
```

Each command accepts `--json` and `--socket`. The report command creates a new file with owner-only permissions. The dashboard downloads the same ZIP format. It contains a summary and a JSON manifest with filenames, generated branch names, commit identifiers, statuses and change counts. It omits the user-entered label, absolute directories, file contents, terminal text and review notes. **Check the filenames before sharing.**

## Read the comparison correctly

- Counts describe the net tracked changes from the original commit to the files currently on disk, including staged and unstaged edits. An edit later undone can disappear. Untracked entries contribute names only. Ignored files are excluded. To compare a new file, stage it in the relevant checkout first.
- A shared path warrants review. Two terminals might have made identical changes or edited unrelated lines. CodePiper does not infer conflicts, select a winner, merge branches, commit or push.
- Renames include the original name in the overlap calculation. Patches compare the requested path on both sides. Use the one-session Git view to follow a rename across names.
- Status can change live. File reads happen when requested, without locking the other terminals. Refresh after a write. A stopped terminal's branch and working files may continue to change independently.
- Each checkout may list up to 2,000 tracked changes and untracked names in total. A text comparison accepts up to 256 KiB per side and an edit distance of 4,000 lines. Use Git directly for larger changes, binary data, submodules or unresolved conflicts. If one checkout cannot be read the others remain available.

## Return to a run

Use **Recent runs** on the dashboard or **Run history** on the comparison page. A letter always identifies its original position. The status and the checkout answer separate questions.

| What the dashboard shows       | What to do                                                                                                                                                  |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Starting                       | Wait for the bounded automatic checks. Use **Refresh** if startup takes longer.                                                                             |
| Stopped or crashed             | Open **History**. If the checkout is available, compare tracked changes or review commits.                                                                  |
| Didn’t start or interrupted    | Look for **Checkout retained**. A verified worktree can be read and compared without a running terminal. Check Git and tmux before starting more processes. |
| Missing or unverified checkout | Inspect `git worktree list` in the source repository. A planned path is only a record of intent.                                                            |
| Expired history or no record   | The original result may be unknowable. Verify local work in Git.                                                                                            |

### Find a launch after losing the reply

Choose **Check run history** or reload the page. If the reference matches, **Open recovered run** takes you to that exact attempt, even when the label is reused. The page keeps the launch reference in its address while waiting. A missing match can mean the daemon is still checking prerequisites, a browser or daemon lacks reference support, or history has already expired. Inspect recent entries, Git and tmux before starting more processes.

If you need another tab, select **Copy reference**, then open [**Sessions → Find launch**](session-launch.md#check-from-another-tab-or-device) on the same daemon. Paste the reference and select **Check reference**. **Review run** takes you to the matching comparison without starting a new run.

From the CLI, generate a fresh UUID for one intended launch and keep it until you have a result.

```sh
reference=$(bun -e 'console.log(crypto.randomUUID())')
codepiper parallel start -p codex -p opencode --launch-id "$reference"
codepiper parallel list --launch-id "$reference"
```

A nonzero exit can still mean some terminals started. A repeated reference on an updated daemon returns the original run ID in a conflict message. Use `codepiper parallel show <run-id>` to read the result. References expire with their runs. Older daemons may ignore this option. See the [launch contract](../api/parallel.md#recover-a-launch) before designing a retry policy.

**Reuse setup** copies the source directory, original commit, run name and ordered providers into an editable form. Change the commit if you want a later starting point. Starting the run creates a separate worktree for every selection. It does not rerun only the failures, copy prompts or bring over uncommitted changes.

## Recovery and cleanup

Use **Find checkouts** on the parallel page even after a run has expired. Choose the original repository or a subdirectory of its source checkout, then select **Inspect worktrees**. An existing comparison preselects its source. No lookup runs before confirmation.

The [inspector](../api/retained-worktrees.md) shows matching registered paths, current branch, commit and counts for tracked, untracked and ignored changes. The counts can group entire directories. An unavailable count is unknown. **Copy path** appears only for verified registrations. A matching path can still be active, manually created or on a different branch. Use `git worktree list` locally if the result is partial.

A successful comparison refresh takes precedence over older session information. Newer live updates still apply. If a refresh fails, check the status warning before relying on the displayed results.

Worktrees are separate directories in the same Git repository. They share refs, Git configuration, hooks and access to the host. Only run trusted projects. They are not a sandbox.

CodePiper keeps the parallel checkouts in a sibling directory named `<repo>-worktrees`. Stopping a terminal, killing its process and expiring an old session record leave those checkouts on disk. The comparison relies on retained launch and session records. The default startup cleanup can prune completed sessions after 24 hours. Export the report before cleanup or select an appropriate [retention policy](../api/metrics-and-maintenance.md).

If a start is incomplete, look at the returned candidate numbers and directories, then check `git worktree list` before trying again. Successful terminals continue running. Check free session capacity, provider availability and the repository's local branch and hook settings.

Before removing a checkout, stop its session, inspect `git -C /path/to/checkout status --ignored`, preserve the changes you need and verify the commit is reachable from the intended branch. Use `git worktree remove /path/to/checkout` from the original repository when ready. Do not force removal to bypass a dirty checkout. The branch remains until you remove it separately.

For a single session, `start --worktree` creates a branch automatically. Choose `--create-branch name` for a named new branch or `--branch name` for an existing local branch. `--base` applies only to a new branch. Add `--keep-worktree` to retain a clean checkout too. Ordinary stop and kill skip cleanup if Git reports tracked, untracked or ignored changes.

A clean single-session worktree can still have a user. CodePiper leaves it on disk if another active or starting session on this daemon uses the directory or a subdirectory, or if it cannot verify the paths. Starting a session inside a checkout being removed fails. Inspect the directory before trying again.

This check uses the starting directories known to this daemon. A shell can change directories later. A separate editor, daemon or terminal can also use the checkout. Choose `--keep-worktree` when sharing a directory. A preserved worktree stays on disk until you remove it yourself.

## Design references

[T3 Code's thread sidebar](https://t3.codes/docs/thread-sidebar) and [diff viewer](https://t3.codes/docs/diffs) informed the navigation between work and review. [Orca's parallel workspaces](https://orca.dev/docs) informed the decision to give each attempt a separate worktree. CodePiper uses local Git and tmux, which keeps a terminal accessible after a daemon restart. See [the HTTP contract](../api/parallel.md) and [terminal flow control](terminal-flow.md).
