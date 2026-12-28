# Review a session’s changes

Open a session and choose **Git**. CodePiper reads the repository available to that session. A review can include several files, individual commits and local changes. Nothing is sent to an agent when you add a note.

## Choose the changes

| Source              | Old side                                                        | New side        |
| ------------------- | --------------------------------------------------------------- | --------------- |
| Changes · Staged    | Current commit                                                  | Index           |
| Changes · Unstaged  | Index                                                           | Working tree    |
| Changes · Untracked | Absent                                                          | Working tree    |
| Compare             | Common ancestor of the selected base and current commit         | Current commit  |
| Commits             | Selected commit’s first parent, or absent for an initial commit | Selected commit |

A partially staged file appears twice. Each entry has its own notes and review mark. A renamed file shows both paths. Choose **Changes** to return from a comparison. **Compare** lists local branches and **Commits** shows up to 100 recent commits.

The link `/sessions/:id/git?base=<commit-id>` opens a comparison against the current commit. The link accepts a full 40 or 64 digit hexadecimal commit ID. For example, a worktree’s starting commit lets you inspect the work committed since it branched off. Open **Changes** separately to inspect local edits.

## Work through a review

1. Filter by filename or directory. Press Enter to open the first match. Within the file list, use Up and Down to focus adjacent entries and Enter to open one.
2. Read the old and new versions side by side or choose **Unified**. Narrow screens start in the unified view. The arrows change files. On a phone, the back arrow returns to the file list.
3. Choose **Add note** for the whole file. For a line, choose its line number or select a range in the editor and press Cmd or Ctrl + Enter. You can also choose **Old lines** or **New lines** in the form and type a range. Leave **To** empty to comment on a single line. Images, binary files and empty files accept whole-file notes.
4. Choose **Save note** or press Cmd or Ctrl + Enter while writing. Escape cancels. CodePiper asks before discarding unsaved text. Use **Mark reviewed** to track your place. **Next to review** opens another unchecked entry. These actions leave Git unchanged. The separate plus and minus controls stage or unstage files.
5. Open **Notes** to edit or remove feedback, then **Preview prompt**. Check the paths, sides, line numbers and text. Choose **Copy prompt** and paste it into the agent you want to address. If the browser blocks clipboard access, copy the selected text manually.

## When the repository changes

**Refresh changes** reloads the selected diff and rechecks marked entries in the current list. CodePiper also checks working files and branch comparisons when you open Notes, preview the prompt and copy it. An outdated note stays readable and is omitted from the prompt. If a change affects which notes belong in the preview, the copy stops so you can review the new list. When a check fails, retry it before copying.

To move a note onto a revised version of the same change, open the revised file, open Notes, choose **Attach to current file**, verify the lines and save. A note on a removed file, a different branch or a newly staged version keeps its original target. Copy its wording into a new note if needed. The checks read Git snapshots and cannot lock out an edit made after checking.

## Privacy and scope

Review notes and marks live in memory on this session page. Switching between Git and the other tabs of the same session keeps them. Leaving the session or reloading clears them. Copy any feedback you need before leaving. The browser may remember a chosen base branch. CodePiper does not save review comments or file contents in browser storage or send comments to the daemon.

The prompt contains paths, Git context, selected line numbers and your feedback. It includes source text only if you put that text into your feedback. Copying puts the prompt on the device clipboard.

## Design references

[Orca’s diff viewer](https://orca.dev/docs/review/diff-viewer) and [annotation workflow](https://orca.dev/docs/review/annotate-ai-diff) informed line selection and batching. [T3 Code’s diff pane](https://t3.codes/docs/diffs) informed the separation of working changes, branch comparisons and commits. These references were reviewed on 27 December 2026. CodePiper uses its existing read-only Monaco editor and an explicit clipboard handoff.
