# Search session history

CodePiper stores messages and events for Claude Code sessions. In the dashboard, use the [**Logs** and **Events** tabs](../../packages/site/src/content/docs/getting-started/dashboard.mdx#find-a-message-or-event).

In [**Conversation**](../../packages/site/src/content/docs/getting-started/dashboard.mdx#search-without-losing-your-place), Ctrl+F or ⌘+F searches the same stored messages. Enter and Shift+Enter cycle through the results on screen. **Search earlier** reads farther back. Opening a result in context keeps the reader in place. The entry number links to that message in **Logs**.

## Command line

```sh
codepiper history <session-id> [--events] [--search <text>] [--role <role> | --source <source>] [--before <id> | --after <id> | --around <id>] [--limit N] [--json]
```

```sh
codepiper history abc-123 --search 'retry budget' --role assistant
codepiper history abc-123 --around 184
codepiper history abc-123 --events --source hook --limit 10 --json
```

A search takes text literally and ignores case and accents. It reads on until it finds something, and Ctrl+C stops it. To continue, repeat the command with the `--before` ID that it prints. Use `--around` without filters.

Your shell may save what you type. For a private search, use the dashboard, which keeps the text out of the URL and out of browser storage. Scripts can use the [history route](../api/history.md).
