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

## Schedule cleanup

**Periodic cleanup is off by default.** The existing startup cleanup still runs on every daemon start. It removes all `STOPPED` and `CRASHED` session records last updated more than 24 hours ago.

Deletion also removes linked records through SQLite foreign keys, including events, token usage, policy decisions and transcript rows. Back up any history you need before starting the daemon. The periodic job never deletes files or sends commands to running sessions.

To check for old sessions once an hour while the daemon runs, start it with the following setting.

```sh
CODEPIPER_CLEANUP_INTERVAL_MINUTES=60 codepiper daemon
```

- Use a whole number from `1` to `1440` minutes. The setting changes the frequency only. The 24-hour retention period stays fixed.
- Unset the variable or set it to `0` to disable the schedule on the next launch. Invalid values leave the schedule disabled and produce a warning.
- The first scheduled pass waits one full interval. Each pass removes at most 25 eligible sessions, oldest first. A large session may have many linked rows in the same transaction. Managed sessions and those linked to steps of pending or running workflows are skipped.
- A pass skips an interval if a request or its handler is still active, even when the client disconnected during a resume. Sustained traffic can delay cleanup. Idle dashboard WebSockets do not block it.
- A failed pass logs a warning and retries at the next interval. The daemon cancels the timer before shutdown or restart.

The batch limit and extra checks apply only to scheduled passes. Disabling the schedule leaves startup cleanup unchanged.
