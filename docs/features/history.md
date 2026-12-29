# Search session history

CodePiper stores messages and events for Claude Code sessions. In the dashboard, use the [**Logs** and **Events** tabs](../../packages/site/src/content/docs/getting-started/dashboard.mdx#find-a-message-or-event).

## Command line

```sh
codepiper history <session-id> [--events] [--search <text>] [--role <role> | --source <source>] [--before <id> | --after <id> | --around <id>] [--limit N] [--json]
```

```sh
codepiper history abc-123 --search 'retry budget' --role assistant
codepiper history abc-123 --around 184
codepiper history abc-123 --events --source hook --limit 10 --json
```

A search takes text literally and ignores case. To continue, repeat the command with the `--before` ID that it prints. A page can be empty and still have older results behind it. Use `--around` without filters.

Your shell may save what you type. For a private search, use the dashboard, which keeps the text out of the URL and out of browser storage. Scripts can use the [history route](../api/history.md).
