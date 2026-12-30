# Review a session's changes

[Review changed files](../../packages/site/src/content/docs/getting-started/dashboard.mdx#review-changed-files) has the basic steps. This page explains what you compare and when a note goes out of date.

## What you compare

| Tab or group       | Old side                                        | New side       |
| ------------------ | ----------------------------------------------- | -------------- |
| Changes, staged    | Current commit                                  | Index          |
| Changes, unstaged  | Index                                           | File on disk   |
| Changes, untracked | Nothing                                         | File on disk   |
| Compare            | Where the current commit left the chosen branch | Current commit |
| Commits            | The commit's first parent                       | The commit     |

A file that is partly staged appears twice, with separate notes and marks. **Commits** shows the last 100. To compare with a certain commit, open `/sessions/:id/git?base=<full commit ID>`.

## Notes

Choose **Add note** for the whole file, or select lines first. **Mark reviewed** and **Next to review** help you keep your place. They change nothing in Git.

You can **Pause** a note, open another session and return with **Continue review**. Each session can have one unfinished note.

**Preview prompt** joins the notes into one message with paths, line numbers and your text, without the source code. **Send to this session** types it into the terminal and presses Enter, under the same [policies](../../packages/site/src/content/docs/concepts/policies.mdx) as a typed prompt. Sent notes stay in the list, and the next prompt skips them. If the answer is lost, the notes say that they may have arrived. Check the terminal before you send them again.

Until you send them, notes stay in the memory of one browser tab. Reloading, closing the tab, signing out or deleting the session removes them.

## When files change

While a file is open, the page keeps the text that you are reading. If the file changes, the page says so and offers **Load the new version**. A changed file loses its reviewed mark. **Refresh changes** reads everything again.

**Stage** takes only text that you read. If a file changed after you opened it, nothing is staged and the page names the file. Files that you never opened are staged as they are on disk.

CodePiper compares each noted file with the version you read when you return to the review, and before you preview or copy the prompt. An outdated note stays readable but is left out of the prompt. To move it to the new version, open the file, open **Notes**, choose **Attach to current file**, check the lines and save.

## Large files, links and phones

The diff shows files of up to 2 MiB. For a larger file, choose **Show patch**. Images appear side by side, and other binary files have no preview. A symbolic link shows the path it points to, and a submodule, or another repository inside the folder, the commit it is on. The line below the file name says when a change makes a file executable, or stops that.

On a phone you read the patch first, because the diff editor is a download of about 1 MB. **Open the diff editor** loads it.
