# Find and keep sessions

## In the dashboard and CLI

Search in **Sessions** covers names, IDs, folders, providers, tags, parallel run names, managed branches and models. The **Tag** filter needs the exact tag.

Select **Project** to group managed worktrees under their original repository. Other sessions use their launch folder. Projects with the same name show their full paths. **New Session** uses the selected project and provider as editable defaults. It leaves the branch, arguments and permissions for you to choose.

For keyboard shortcuts, quoted phrases, tag searches and older sessions, see [Return to a session](../../packages/site/src/content/docs/getting-started/dashboard.mdx#return-to-a-session).

The status **Waiting** lists the sessions that need you: a permission or question is open, a turn is finished, or a turn failed. They always come first, the longest wait at the top. Codex and OpenCode do not report this, so their status is unknown while they run.

Choose **Tags** on a session to edit its list, then **Save tags**. A new session has no tags. Everyone who can sign in can read them.

Choose **Keep history** in a session's menu to protect it from [automatic cleanup](../api/metrics-and-maintenance.md) and from deletion. **Stop keeping history…** undoes it. A pin only changes the order in your browser, and `--keep-worktree` only protects files.

```sh
codepiper sessions --project .
codepiper sessions --waiting
codepiper sessions --search sonnet
codepiper tag ID release
codepiper keep ID
codepiper sessions --kept --json
codepiper keep ID --off
```

## In the API

[List sessions](../../packages/site/src/content/docs/api/rest.mdx#list-sessions) has the filters. A repeated filter, a value over 256 characters or an invalid tag returns `400`.

`PUT /sessions/:id/keep` takes `{"kept":true}` or `{"kept":false}`. A change sends `session_keep_updated` on the `sessions` WebSocket topic.

`PUT /sessions/:id/tags` replaces the whole list and returns what it saved.

```json
{ "tags": [" Release ", "Needs   Review", "release"] }
```

This saves `["release","needs review"]`. The daemon trims spaces, uses lowercase and Unicode NFC, and drops repeats. A list can have 12 tags of up to 32 characters, counted before repeats are dropped. Commas and control characters are not allowed. A change sends `session_tags_updated`. Other session messages can come without `tags`, so keep the ones you have.
