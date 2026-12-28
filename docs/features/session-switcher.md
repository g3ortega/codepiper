# Switch sessions

After signing in, select **Switch sessions** in the header or press **⌘ K** on macOS or **Ctrl K** on Windows and Linux. On a phone, tap **Switch** beside the live session shortcuts. With no live sessions, choose **More → Switch sessions**.

- Search by session name, ID, project path, provider, tag or parallel run name. Combine words across fields. For example, `cart opencode #launch` matches a session in the cart project running OpenCode with a launch tag. Matching ignores case. Search runs in the browser.
- **↑** and **↓** move between results. **Enter** opens the terminal. **Shift Enter** opens Git review. From the search field either shortcut uses the first result. Within a result, **←** and **→** move between the terminal, Git, pin and available comparison actions. In the search field they still move the caret. **Tab** follows your browser’s keyboard navigation settings. **Escape** dismisses the dialog and returns focus.
- The shortcut leaves form fields, editors, terminals and other dialogs alone. Use the header button while typing in a terminal. **Ctrl K** still goes to the terminal.
- Select the **waiting** count to open the next terminal that needs input or permission. The shortcut cycles through waiting sessions without answering or approving anything. It disappears when the only waiting terminal is already open.
- For a worktree, the search also checks the original project path. Choose **Parallel run** under a member to open its comparison. Use **Parallel sessions** to view runs or launch a new one. **All sessions** includes stopped and crashed sessions.

## Which sessions appear first

The dashboard, sidebar, phone shortcuts and switcher share one list. Waiting sessions come first, ordered by oldest session update. Visiting or pinning a waiting session leaves that order intact. Other live sessions follow in this order.

1. Pinned sessions, most recently pinned first.
2. Recently opened sessions, most recent visit first.
3. Remaining live sessions, newest first.

The sidebar and phone show five shortcuts. The switcher searches all live sessions. The dashboard fills unused places with saved sessions. WebSocket updates refresh names, tags and status. Reconnecting loads a new list.

## Browser storage

The browser stores only pinned session IDs and the last ten distinct visited session IDs in `codepiper.session-navigation.v1`. These preferences are shared across tabs on this origin and survive sign-out. Clear site data to remove them. When storage is unavailable, they last until reload.

## Design references

[T3 Code’s sidebar](https://t3.codes/docs/thread-sidebar) and [keyboard navigation](https://t3.codes/docs/keyboard-focus) informed the pin control and separate move and open actions. [Orca’s Jump Palette](https://orca.dev/docs/model/quick-open) and [agent states](https://orca.dev/docs/model/agents-sessions) informed the shortcut and waiting count. CodePiper uses the daemon’s explicit session status, with no terminal text inspection. References checked 27 December 2026.
