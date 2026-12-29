# History cleanup, metrics and cost

## Delete history

[Cleanup](../../packages/site/src/content/docs/concepts/sessions.mdx#cleanup) in the guide explains how to delete one session, how to delete old ones automatically and how to protect one. By default CodePiper keeps everything.

### History cleanup

`CODEPIPER_RETENTION_HOURS` deletes old sessions at startup, and `CODEPIPER_CLEANUP_INTERVAL_MINUTES` repeats that while the daemon runs. Some details:

- An invalid number of hours prints a warning and deletes nothing. An interval without a number of hours does nothing.
- While the daemon runs, each pass deletes up to 25 sessions, and skips its turn when a request is still open.
- Records of failed launches, and of parallel terminals that never started, follow the same age limit.
- Files, Git branches and worktrees are never deleted by a cleanup.

## Keep history during an upgrade

1. Stop the daemon and [back up](../operations/production-deployment.md#back-up-before-an-upgrade) `~/.codepiper`. A new version can change the database format, even if a later step of its start fails.
2. Run `codepiper retention` from the new version, or `bun run cli retention` in a checkout, with the same user and environment as the daemon.

```sh
codepiper retention
codepiper retention --json
CODEPIPER_DB_PATH=/path/to/copy.db codepiper retention
```

It opens the database read-only. `Automatic cleanup is off` means that nothing will be deleted. If it finds no history and you expected some, check the user and `CODEPIPER_DB_PATH`. The npm 0.2.1 release does not have this command.

The preview covers the next startup. If `protectedByWorkflow` is positive, some old sessions belong to unfinished runs. Startup skips those sessions and then marks the interrupted runs as failed. The next cleanup can remove the sessions. To review them first, start with `CODEPIPER_RETENTION_HOURS=0`, then run `codepiper keep <session-id>` for each one you want to retain.

## Read metrics

`GET /metrics` returns Prometheus text. [The reference](../../packages/site/src/content/docs/api/rest.mdx#health-and-metrics) lists the metrics. They have no session names, IDs or paths, and their counts go down when you delete history.

```sh
curl -fsS --unix-socket "${CODEPIPER_SOCKET:-/tmp/codepiper.sock}" http://localhost/metrics
```

Prometheus can also read it over HTTP with a dashboard session token. That token gives full access to the dashboard, so keep it in a protected file.

```yaml
scrape_configs:
  - job_name: codepiper
    metrics_path: /api/metrics
    authorization:
      type: Bearer
      credentials_file: /run/secrets/codepiper-session
    static_configs:
      - targets: ["127.0.0.1:3000"]
```

## Estimate token costs

Estimates use the [Claude API rates](https://platform.claude.com/docs/en/about-claude/pricing) as checked on `pricingDate`. They are not your bill: they leave out subscriptions, discounts, regions and service tiers.

- `costEstimate` is `null` when one request used a model without a known rate. `pricedSubtotal` covers the rest, and `unpricedModels`, `unpricedRequests` and `unpricedTokens` say what is missing.
- `completeFrom` appears when deleted sessions leave a gap in the range. The numbers are complete after that time. `subagentsFrom` does the same for the tokens of subagents, which older versions did not count.
- `totalMessages` counts prompts and replies, not tool output.
- `totalTokens` includes cache reads and writes. Cache writes with an unknown duration (`cacheUnspecifiedTokens`) are priced as five-minute writes.
- Claude Code can write one reply on several lines, or copy it into another conversation. CodePiper [counts each message ID once](https://code.claude.com/docs/en/agent-sdk/cost-tracking).

The rates are in [`pricing.ts`](../../packages/daemon/src/config/pricing.ts). When a price changes, move the old one to `EARLIER_RATES` with its last date, so that older usage keeps its cost. When you add a model, test its aliases, dated IDs, provider prefixes and cache types.
