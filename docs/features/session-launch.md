# Start, recover and resume a session

[Your first session](../../packages/site/src/content/docs/getting-started/first-session.mdx) covers setup and sign-in.

## Choose a working directory

In **New Session** or **New parallel run**, type an absolute path or choose **Browse**. The picker reads folders on the machine running CodePiper. You can use it from a phone without uploading anything.

Open a folder, check the full path at the bottom, then choose **Use folder** to fill in the form. If an unfinished path fails to open, choose **Find in parent** to see possible matches. Changing repositories clears the previous branch or starting commit. You still decide when to start.

After the directory check, **Save workspace** gives the folder a name in both launch forms. The bookmark stores only its path and name. You can keep choosing your model and branch before you start. The [dashboard guide](../../packages/site/src/content/docs/getting-started/dashboard.mdx#choose-a-folder) covers shortcuts and how to manage bookmarks.

Once a session is running, use **@** in the message box to [insert a path from that session](../../packages/site/src/content/docs/guides/multi-device.mdx). The path stays in the draft until you send it.

## If a launch stalls

If the connection breaks, or the dashboard waits 45 seconds without an answer, the session may still be running. CodePiper never repeats a launch by itself. The dashboard keeps a **launch reference**, a random ID for that one attempt.

- **Check Sessions** looks up the attempt and offers to open the session it finds.
- **Check again** repeats the lookup, for example while the daemon is still starting the session.
- **Set aside**, then **Forget reference**, removes the reminder. It does not cancel the launch.

Before you start again, look at your terminals and at `git worktree list`.

From the CLI, make the reference yourself.

```sh
reference=$(bun -e 'console.log(crypto.randomUUID())')
codepiper start -p codex -d /path/to/project --launch-id "$reference"
codepiper sessions --launch-id "$reference" --json
```

### Check from another tab or device

1. Choose **Copy reference** where the launch stalled.
2. Sign in to the same daemon, open **Sessions → Find launch** and paste it.
3. Choose **Check reference**, then **Open session** or **Review run**.

An empty result does not prove that nothing started. The request can still be on its way, or its record was deleted. [Launch states](../api/session-launches.md) explains each answer.

## Recover or resume

**Recover** reconnects to a terminal that is still running in tmux. If tmux does not answer, check again before you replace the session, because the terminal may still be there.

**Resume** starts a new process with a Claude Code or Codex conversation that CodePiper knows. **Resume by ID** opens the form for a new session, where you paste the conversation ID. Arguments, environment sets and dangerous mode from the old session are not copied.

CodePiper needs **Resume by ID** in two cases:

- A fork gets a new conversation ID. Claude Code reports it when it starts. Codex does not, so find it in the provider's own list.
- An older record can hold the ID of the parent conversation instead. CodePiper ignores it, so that it does not reopen the wrong conversation.

### When CodePiper removed the checkout

When you stop a session, CodePiper removes its worktree if it is clean, and saves the branch and commit. **Resume** creates the worktree again if the branch still points to that commit, no other worktree uses it, and the folder is free. Otherwise it refuses. Run `git worktree list`, then start a session in the folder you want.

### When a stop fails

If tmux cannot confirm that the terminal ended, the session stays in the list. Check the terminal before you try again. The process may already have been interrupted.
