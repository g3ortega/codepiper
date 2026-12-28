# Start a session

Sign in, then choose a provider under **Start a session** on the empty dashboard. You can also select **New Session** in the navigation or on the Sessions page. CodePiper opens its live connection after authentication, so taking time to set up MFA won’t use up reconnect attempts.

1. **Choose a provider** with its command and tmux on the daemon’s PATH. CodePiper suggests an installed provider and keeps your explicit selection when it checks again. **CLI found** describes installed tools only. You may still need to sign in to the provider. If either command is missing, install it where the daemon runs and select **Check providers again**. Older daemons may show **Not checked** and still allow a launch.
2. **Set the working directory** by entering an absolute path on the daemon machine, such as `/Users/alex/project`, or selecting a saved workspace. **Use typed path** restores the text you entered. A late directory check can’t replace a newer result.
3. For isolated work in a Git repository, select **Use Git worktree** and enter a branch name. Changing projects or switching to **Resume by ID** clears the worktree selection. Use the provider’s conversation ID for a resume or fork. OpenCode manages conversations interactively in its terminal.
4. **Review the settings** and any optional environment sets. **Advanced Options** starts closed for new sessions. Leave **Dangerous Mode** off unless you intend to bypass policy checks. Enabling it requires confirmation, and changing launch settings clears that confirmation. Cancel or press Escape before submitting to discard the draft.
5. Select **Create Session** to open the new terminal. While the request is in progress, the form stays locked to avoid duplicates. The session also appears in the [switcher](session-switcher.md).

## If a launch stalls

A failed directory, branch or provider check can be retried in place. A failed workspace lookup still lets you type a path.

If the daemon rejects the settings, review them before submitting again. If the connection drops or the browser waits 45 seconds without confirmation, the original session may already be running. Select **Check Sessions** to refresh the list and look up the exact request. A matched session can be opened even if a filter hides it. CodePiper never automatically repeats the launch.

The dashboard puts one random launch reference in tab storage before submission. Closing the dialog and reloading leave an unconfirmed attempt visible in Sessions and on the dashboard. If the browser blocks tab storage, the reference lasts only while the current page is open. Copy it before reloading. Opening the match, dismissing the reference or signing out clears it. Neither a form draft nor the command is written to tab storage.

Use **Check again** if the request is still starting, the daemon is unreachable or you cannot find the attempt yet. **Set aside** followed by **Forget reference** removes the reminder. This does not cancel a request. Check local terminals and [worktrees](parallel-sessions.md#recovery-and-cleanup) before intentionally starting another one.

From the CLI, generate a new reference before starting. Save it separately if you may lose this shell.

```sh
reference=$(bun -e 'console.log(crypto.randomUUID())')
codepiper start -p codex -d /path/to/project --launch-id "$reference"
codepiper sessions --launch-id "$reference" --json
```

The read-only lookup returns the [launch state](../api/session-launches.md) and a session ID only after registration. Losing the record, changing databases or using an older daemon can remove this protection. Two different references are two independent requests.

### Check from another tab or device

1. Select **Copy reference** on the recovery panel. If clipboard access fails, select the entire UUID and copy it manually. Keep it private. It identifies an attempt on this daemon.
2. Sign in to the same daemon. Open **Sessions → Find launch** and paste the full reference, including hyphens. A reference saved from the CLI works too. Use the launch reference, not a session ID or conversation ID.
3. Select **Check reference** or press **Enter**. The two reads are independent. **Open session** links to the exact registered session. **Review run** opens a matching parallel comparison. If you reused one reference for both kinds of launch, the results can include both. Check the type and ID before opening a result.
4. If a check failed, run it again. An empty result can mean the request is still arriving, a record expired or this daemon lacks support. Inspect the terminal and Git before choosing to start again. A missing match cannot tell you whether a process exists.

Editing the input clears earlier results. Closing the dialog forgets the pasted value. The lookup starts no terminal and never replaces a pending reminder, even in a tab with an unconfirmed session. It does not add the pasted value to the address bar or browser storage. An ID copied to the system clipboard remains there according to your device’s clipboard settings.

## Recover or resume

- **Recover** reconnects to a live tmux terminal. An unavailable tmux server may conceal a running terminal. Recheck before replacing it. If the provider asks a question while CodePiper reconnects, the newer request takes priority over the earlier status.
- **Resume** asks Claude Code or Codex to reopen a known conversation after the process stops. Managed worktrees must still belong to their original repository. CodePiper does not infer Codex identity from the most recent transcript in a directory.
- **Resume by ID** in a stopped terminal opens a new form when the conversation ID is unknown. Check the provider and directory, then give the provider’s conversation ID. This starts a new CodePiper session. Launch arguments, environment sets and policy bypass settings stay behind. For a managed worktree, select the directory yourself after confirming its identity.

### When CodePiper removed the checkout

If CodePiper stopped a session and removed its clean, managed worktree, **Resume** can recreate it. The daemon records the original branch, commit and repository identity only when it removes the checkout. It verifies all three and checks the path before recreating it. If the branch moved, another worktree uses it, the path is occupied or the repository changed, the daemon refuses the restore. Inspect `git worktree list` and the branch before choosing a different directory. Older records without that evidence cannot automatically recreate a missing checkout.

A fork has its own conversation. An older record may contain its parent’s ID. CodePiper ignores that ID for automatic resume. A matching Claude Code SessionStart hook can identify a distinct child. For a Codex fork, enter the child ID manually. Use the provider’s session list if you don’t have it.

**Stop** remains available while a terminal is waiting for input or permission. If tmux cannot confirm termination, the session stays on record. Recheck the terminal before trying another action. A failed stop can still interrupt the process. Read the [worktree cleanup rules](parallel-sessions.md) before stopping a session in a shared checkout.
