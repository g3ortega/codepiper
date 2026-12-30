# Models

[Choose a model](../../packages/site/src/content/docs/concepts/sessions.mdx#choose-a-model) shows how to start a session with a model and effort, and how to read the model it used. This page has the rules behind it.

## What CodePiper checks

- A model is an ID or alias of up to 128 characters: letters, digits and `._:/+@-`, with an optional `[1m]` at the end.
- An effort must be in the provider's list, which `GET /providers` returns in `launchHints.model.efforts`.
- For Codex, the daemon runs `codex debug models --bundled` with an empty home folder. If it lists your model without your effort, the launch fails with `400` before anything starts. If the model is not in the list, or the list cannot be read, Codex decides. Only `persistent` always needs a model that the list shows with it.
- Claude Code also takes up to three fallback models, which it tries in order when the model is overloaded. CodePiper passes them again on every resume, because the conversation does not keep them.
- You cannot give the same setting twice, as an option and in the provider's own arguments.

A provider can still choose another model than the one you asked for. **Requested at launch** is what CodePiper passed on. **Last transcript model** is what Claude Code reported with its last reply, and **Last reported effort** comes from its last hook. Codex and OpenCode report nothing, so CodePiper shows `unknown`.

## Changing the model

Type `/model` in Claude Code or Codex, or `/models` in OpenCode. CodePiper does not type it for you, because it could end up inside a prompt you are writing. `PUT /sessions/:id/model` returns `409`.

A conversation keeps the model it used last when you resume it, not the one you launched it with. Claude Code forgets the effort when it reopens a conversation, so CodePiper passes the last effort it knows again. Model and effort settings in saved provider arguments are left out.

To move a conversation to another model without `/model`, restart its terminal: choose **Restart with this model** in the model details, or run `codepiper resume <session-id> --model <id> --restart`. CodePiper answers `409` while a turn or a subagent is running or a question is open. It cannot see a running turn in Codex, and the restart stops it.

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
