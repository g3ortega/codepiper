# Model selection

Use the paths below on the daemon socket. For [authenticated HTTP](README.md#authentication), prefix each path with `/api`.

## Discover launch support

Check `GET /providers` for `launchHints.model` before sending settings. It includes `efforts` and, for Codex, `bundled: true`. Older daemons can silently ignore unknown fields. OpenCode omits this hint.

`GET /providers/codex/models` returns `{ "models": [...] }`. Each entry has an `id`, `efforts` and an optional `defaultEffort`. The daemon runs `codex debug models --bundled` on demand with an empty temporary home and no account credentials. It returns visible picker fields only. Concurrent requests for the same binary share one probe. A successful result lasts 30 seconds. Replacing the executable invalidates the cached list. The limits are five seconds and 4 MiB of output. A missing CLI, incompatible response or failed probe returns `503`. Manual IDs and provider defaults remain available.

## Request a model

```http
POST /sessions HTTP/1.1
Content-Type: application/json

{"provider":"claude-code","cwd":"/projects/example","model":"sonnet","effort":"high"}
```

Both settings are optional. Use an ID or alias of up to 128 characters. Start with an ASCII letter or digit. Subsequent characters may also include `._:/+@-` and an optional trailing `[1m]`. Pick an effort from the provider's advertised list. Each model may accept a subset. Invalid settings and conflicting model overrides in `args` return `400`. The daemon saves requested settings under `session.metadata.launch`.

When both Codex settings are present, the daemon checks the pair against the installed list. An unsupported effort for a known ID returns `400` before any session or worktree starts. If the ID is custom or the catalog is unavailable, the CLI decides whether to accept the pair. Omitting either option skips the probe.

For `POST /parallel`, supply one entry per provider, in order. Use `null` to keep the default.

```json
{
  "cwd": "/projects/example",
  "providers": ["codex", "opencode", "codex"],
  "models": [{ "effort": "medium" }, null, { "effort": "high" }]
}
```

Each object must contain a model, effort or both. Only those keys are accepted. The daemon validates the whole array before reserving a run. `group.models` keeps every choice, including failed starts. The field is absent when every candidate uses the default.

## Read the last observation

`GET /sessions/:id/model` returns the launch request separately from the last valid model recorded by an assistant transcript event.

```json
{
  "provider": "claude-code",
  "launch": { "model": "sonnet", "effort": "high" },
  "model": "unknown",
  "source": "unknown",
  "supportsModelSwitch": false
}
```

With a recorded observation, `source` is `"transcript"`, `model` is the observed ID and `observedAt` is the event time in ISO 8601 format. `launch` is absent if no structured settings were saved. The response excludes provider arguments.

The observed response includes `eventId`. If earlier replies used different models, `previous` contains up to five `{eventId, model, observedAt}` entries, newest first. Adjacent replies with the same ID for the model collapse to one observation. The daemon looks back up to 255 additional candidates after the latest valid observation. A change can be a provider fallback. No operator action is implied. Use [history context](history.md#follow-the-cursors) with the event ID to read that exchange.

`PUT /sessions/:id/model` returns `409` with instructions to use the [terminal picker](../features/models.md#check-a-session). It sends no input. Both routes return `404` for unknown sessions.
