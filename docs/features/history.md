# Find a message or event

Open a saved or running session. Use **Logs** for the conversation and **Events** for recorded payloads. These tabs appear when the provider supports them. To find a session by name, path or tag, use the [session library](session-library.md).

1. Enter a phrase and press Enter. Search treats punctuation literally and ignores case. Choose a role in Logs or a source in Events to narrow the results.
2. Choose **Show in context** to see neighboring entries without the filters. **Back to results** or Escape returns to the selected result.
3. Choose **Search earlier** to continue through older records. A page can contain only metadata. Keep going while the button is available.

Entries appear newest first. Long matches show an excerpt around the first occurrence. An ellipsis marks text outside the excerpt. Expand an event to read its payload. To see tool calls and their results in conversation order, open **Terminal → Conversation** (**Chat** on a phone).

The unfiltered list checks for updates while the tab is visible and you’re at the top. **Latest** returns there. **Retry** repeats a failed request without clearing the entries you were reading. A search stays in the current tab. The dashboard sends the query in the request body and leaves it out of the URL and browser storage.

## Command line

```sh
codepiper history <session-id> [--events] [--search <text>] [--role <role> | --source <source>] [--before <id> | --after <id> | --around <id>] [--limit N] [--json]
```

Find an assistant’s reply, inspect its neighbors by ID, or read the latest hook events.

```sh
codepiper history abc-123 --search 'retry budget' --role assistant
codepiper history abc-123 --around 184
codepiper history abc-123 --events --source hook --limit 10 --json
```

Use the dashboard for sensitive searches. Your shell may save command arguments. For scripts, see the [history API](../api/history.md) for cursor rules.
