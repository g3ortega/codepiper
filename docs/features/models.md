# Models

[Choose a model](../../packages/site/src/content/docs/concepts/sessions.mdx#choose-a-model) shows how to start a session with a model and effort, and how to read the model it used. This page has the rules behind it.

## What CodePiper checks

- A model is an ID or alias of up to 128 characters: letters, digits and `._:/+@-`, with an optional `[1m]` at the end.
- An effort must be in the provider's list, which `GET /providers` returns in `launchHints.model.efforts`.
- For Codex, the daemon runs `codex debug models --bundled` with an empty home folder. If it lists your model without your effort, the launch fails with `400` before anything starts. If the model is not in the list, or the list cannot be read, Codex decides.
- You cannot give the same setting twice, as an option and in the provider's own arguments.

A provider can still choose another model than the one you asked for. **Requested at launch** is what CodePiper passed on. **Last transcript model** is what Claude Code reported with its last reply. Codex and OpenCode report nothing, so CodePiper shows `unknown`.

## Changing the model

Type `/model` in Claude Code or Codex, or `/models` in OpenCode. CodePiper does not type it for you, because it could end up inside a prompt you are writing. `PUT /sessions/:id/model` returns `409`.

`codepiper model <session-id>` also lists up to five earlier models with their event numbers. `codepiper history <session-id> --around <event>` shows the messages around the change.

## In a parallel run

Put `--model` and `--effort` after the `-p` they belong to. In the API, send one entry for each provider and `null` for its defaults.

```json
{
  "cwd": "/projects/example",
  "providers": ["codex", "opencode", "codex"],
  "models": [{ "effort": "medium" }, null, { "effort": "high" }]
}
```
