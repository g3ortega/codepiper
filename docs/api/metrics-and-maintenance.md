# Daemon metrics and session cleanup

## Read metrics

Use the daemon's owner-only Unix socket for a local check. This works without the dashboard.

```sh
curl -fsS --unix-socket "${CODEPIPER_SOCKET:-/tmp/codepiper.sock}" http://localhost/metrics
```

With the dashboard enabled, use `GET /api/metrics` on the dashboard port. The usual [session authentication and API limits](README.md#authentication) apply. A missing or expired session returns `401`. CodePiper opens no additional port and grants no public access to metrics.

Successful requests return `200`, `Content-Type: text/plain; version=0.0.4; charset=utf-8` and `Cache-Control: no-store`. The body uses the [Prometheus text format](https://prometheus.io/docs/instrumenting/exposition_formats/). If collection fails, the daemon returns `500` with `{"error":"Metrics unavailable"}` and no partial samples.

| Gauge                                       | Meaning                                                                                                                            |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `codepiper_process_uptime_seconds`          | Seconds since the daemon process started                                                                                           |
| `codepiper_process_resident_memory_bytes`   | Resident memory of the daemon process                                                                                              |
| `codepiper_sessions{status="…"}`            | Sessions currently in SQLite, grouped by `STARTING`, `RUNNING`, `NEEDS_INPUT`, `NEEDS_PERMISSION`, `STOPPED`, `CRASHED` or `other` |
| `codepiper_workflow_executions{status="…"}` | Stored executions grouped by `pending`, `running`, `completed`, `failed`, `cancelled` or `other`                                   |

Empty groups report zero. Unknown statuses go into `other`. The daemon exports no session or workflow identifiers, names, paths, models, prompts, transcripts, or credentials. Counts reflect stored state and may decrease after cleanup. A scrape does not check tmux or change coding sessions. See [the health endpoint](README.md#http-api) for zombie detection.

### Prometheus on the same host

A trusted local collector can use the [Prometheus HTTP configuration](https://prometheus.io/docs/prometheus/latest/configuration/configuration/#http_config) below. Adapt the port and path to the protected credentials file. The file must contain a valid CodePiper bearer session token. That session grants normal dashboard access and successful scrapes refresh its expiry. Keep the token out of URLs and the scrape YAML. Use the Unix socket check above if the collector should not receive that access.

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

Open Analytics or request `GET /analytics/overview?range=7d`. `/analytics/tokens-by-model` breaks down the total. Estimates use the [standard Claude API rates](https://platform.claude.com/docs/en/about-claude/pricing) reviewed on `pricingDate`. Subscription charges, account discounts, region and service-tier adjustments are outside this calculation.

- `totalTokens` includes ordinary input, output, cache reads and cache writes. A zero-token synthetic line contributes nothing. Missing transcript data can make the result incomplete.
- A reply can appear on multiple tool lines or in a copied conversation. For a shared provider message ID, CodePiper uses the row with the most complete usage, breaking ties by earliest stored row. Records without a message ID count individually. The [event history](history.md) keeps the original lines. See [Claude’s guidance on duplicate usage](https://code.claude.com/docs/en/agent-sdk/cost-tracking).
- `cacheWriteHourTokens` identifies writes reported with a one-hour duration. Writes of unknown duration (`cacheUnspecifiedTokens`) use the five-minute estimate. The [cache durations](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) have different prices. CodePiper tests the long-input threshold for each request, including cached input.
- `costEstimate` is `null` if any request has no known price. `pricedSubtotal` covers only priced requests, or is `null` if there are none. Check `unpricedModels`, `unpricedRequests` and `unpricedTokens` before using a subtotal. The CLI, dashboard and CSV keep this distinction.

The [rate table](../../packages/daemon/src/config/pricing.ts) uses explicit model families and versions. When adding a model, test aliases, dated IDs, provider prefixes, all cache categories and unmatched IDs. The dashboard cannot infer a price from the model requested at launch.

## Keep history during an upgrade

Run the development CLI on the daemon host **before** you start the service. Use the same account, database and environment you plan to launch with. Use `bun run cli retention` in a checkout or the following commands with an installed development package.

```sh
codepiper retention
CODEPIPER_RETENTION_HOURS=168 codepiper retention --json
```

The first command shows what the next startup would remove right now. The second previews a week of retention. Both open SQLite read-only. They leave the schema and session data unchanged and never start a service. The npm 0.2.1 release lacks this command. Use a consistent SQLite backup if you want to inspect a copy. Copying a live database file by itself can miss committed changes in the write-ahead log.

```sh
CODEPIPER_DB_PATH=/path/to/copy.db codepiper retention
```

- The preview reads `CODEPIPER_DB_PATH` or the current user's default database. Changing the socket does not select a different database. A missing file stays missing. An unreadable database or an unsupported schema produces an error.
- JSON includes the check time, effective policy, total sessions, and the count of older sessions protected by unfinished workflows. `wouldRemove` counts sessions, events, transcript entries, single launch records and parallel slots. It omits identifiers, paths and conversation contents.
- A failed attempt may lose its launch record even if no terminal ever existed. Linked launch records follow their sessions. A parallel run disappears with its last slot. Cleanup does not remove Git checkouts.
- Sessions marked [Keep history](../features/session-library.md#keep-history) are excluded from `wouldRemove`. The estimate is for startup. Waiting, changing the environment or finishing a workflow can change the result. It does not describe the active daemon's scheduled passes.

Set `CODEPIPER_RETENTION_HOURS=0` **before starting the development daemon** to disable both startup and scheduled session deletion. Use the setting on each launch that should preserve history. For a service, put it in the service environment. It does not restore previously removed rows or prevent manual deletion.

```sh
CODEPIPER_RETENTION_HOURS=0 codepiper daemon --web
```

With no override, the daemon removes eligible `STOPPED` and `CRASHED` sessions last updated **more than 24 hours ago** at startup. To keep a week instead, set `CODEPIPER_RETENTION_HOURS=168`. The value must be a whole number of hours. Empty, negative, fractional or unrepresentable values log a warning and disable automatic deletion. A session exactly at the cutoff survives that pass.

Startup waits for the Unix socket, WebSocket port, optional HTTP port and PID file before it expires saved sessions. If a port is busy, check `codepiper daemon status` first. Choose an available WebSocket port with `CODEPIPER_WS_PORT` or change the dashboard port with `--port`. A failed startup can still initialize the database or apply schema migrations. Back up your history before upgrading.

A cleanup pass removes eligible launch records and sessions in one SQLite transaction. At startup, the same transaction also rebuilds missing usage for retained assistant events. It uses the time recorded with each event, reads payloads one at a time and skips malformed JSON. A failed write rolls back the whole pass. Correcting the error and starting again retries it. Existing usage rows keep their original values.

Startup and scheduled cleanup both skip sessions linked to steps of a pending or running workflow. A completed step still needs its history while the rest of the workflow runs. When the execution finishes, the next cleanup can remove its old sessions.

Deleting a session removes associated events, token usage, policy decisions, tags and transcript rows. Links to that session in workflow steps become null. Back up any history you need before changing the retention period. These passes never delete project files or send commands to running sessions. Authentication expiry is independent of session history.

## Schedule cleanup

Periodic cleanup is off by default. To check every hour and retain seven days, start the development daemon with both settings.

```sh
CODEPIPER_RETENTION_HOURS=168 CODEPIPER_CLEANUP_INTERVAL_MINUTES=60 codepiper daemon
```

- Use a whole interval from `1` to `1440` minutes. Unset it or use `0` to disable only the timer. An invalid interval also disables only the timer and produces a warning.
- The first scheduled pass waits one full interval. Each pass removes at most 25 eligible sessions, oldest first, and skips managed sessions. Startup has no batch limit. A single session may have many dependent rows.
- A scheduled pass skips an interval if a request or its handler is still active, even when the client disconnected during a resume. Sustained traffic can delay cleanup. Idle dashboard WebSockets do not block it.
- A failed scheduled pass logs a warning and retries at the next interval. The daemon cancels the timer before shutdown or restart.

Use `bun run test:retention-smoke` in a development checkout for the [three-start test](../../scripts/README.md#terminal-recovery) with a temporary database.
