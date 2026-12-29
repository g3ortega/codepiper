# Working on CodePiper

Read [AGENTS.md](AGENTS.md) first. [How CodePiper works](docs/architecture/overview.md) explains the parts, and the [README](README.md#install-from-source-development-checkout) how to run it.

## Find the code

| Change                          | Start here                                                                                                                                                                               |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CLI commands, options and help  | [`main.ts`](packages/cli/src/main.ts), [command tests](packages/cli/TESTING.md)                                                                                                          |
| Routes                          | [`server.ts`](packages/daemon/src/api/server.ts), [API notes](docs/api/README.md)                                                                                                        |
| Start, resume, stop and prompts | [`sessionManager.ts`](packages/daemon/src/sessions/sessionManager.ts), [`sessionRecovery.ts`](packages/daemon/src/sessions/sessionRecovery.ts)                                           |
| Providers and their arguments   | [`registry.ts`](packages/daemon/src/providers/registry.ts), [`launchModel.ts`](packages/core/src/launchModel.ts)                                                                         |
| Claude Code permissions         | [`hooks.ts`](packages/daemon/src/api/hooks.ts), [POLICY_ENGINE.md](packages/daemon/src/sessions/POLICY_ENGINE.md), [hook-forward](packages/cli/src/commands/hook-forward.md)             |
| Transcripts                     | [TRANSCRIPT_TAILING.md](packages/daemon/src/sessions/TRANSCRIPT_TAILING.md)                                                                                                              |
| Database                        | [`schema.sql`](packages/daemon/src/db/schema.sql), [`db.ts`](packages/daemon/src/db/db.ts)                                                                                               |
| Usage and cost                  | [`usageRequests.ts`](packages/daemon/src/db/usageRequests.ts), [`pricing.ts`](packages/daemon/src/config/pricing.ts), [`analyticsRoutes.ts`](packages/daemon/src/api/analyticsRoutes.ts) |
| Workflows                       | [Workflow engine](packages/daemon/src/workflows/README.md), [step syntax](packages/daemon/src/workflows/WORKFLOW_DSL.md)                                                                 |
| Dashboard                       | [`SessionsPage.tsx`](packages/web/src/pages/SessionsPage.tsx), [terminal input](docs/features/terminal-flow.md)                                                                          |
| Website                         | [`packages/site`](packages/site). A new page also needs a link in [`DocsLayout.astro`](packages/site/src/layouts/DocsLayout.astro)                                                       |

## Do not lose someone's work

- In tests, use your own home folder, database, socket and tmux server. Never the user's `~/.codepiper` or their default tmux server.
- Before you open an existing database with a new version, back it up. A new version can change its format.
- After a lost reply, look up the launch reference. Sending the request again can start a second process.
- Resume only with a conversation ID that was observed. A fork must report its own.
- Send a prompt and its Enter as one operation. Hold back Enter when a permission question is open.
- Answer Claude Code's permission requests through the hook, never by typing a menu number, because the numbers change.
- The requested model and the reported model are two values. Do not type `/model` into someone's prompt.
- Save transcript events and the read position in one transaction. Count each reply once, even when it covers several lines.

## Check the change

Run the tests beside the code, then `bun run check`. [scripts/README.md](scripts/README.md) has the terminal, browser and package tests. For the website, run `bun run check:site` and `bun run build:site`.
