# Contributing

Read [AGENTS.md](AGENTS.md) for the rules that every change must keep, and [How CodePiper works](docs/architecture/overview.md) for the code. The development checks use Bun 1.5.0, Node 24.22.1, tmux 3 or later, and at least one provider CLI.

```sh
bun install
bun run cli doctor
```

Before you commit, `bun run pre-commit` fixes the formatting and runs the type checks and all Bun tests.

## Send a change

1. Branch from `main`.
2. Fix the cause with the smallest change, and add a test that fails without it.
3. Update the documentation in the same pull request.
4. Run the checks below, and list the commands and results in the pull request.

Say so when a change touches sessions, authentication, the database or an API reply. New fields are easier to accept than changed ones.

## Checks

```sh
bun run check
```

This runs the formatter, lint, type checks and all Bun tests. Add the ones that match your change.

| Change                        | Run                                                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Dashboard                     | `bun run --cwd packages/web lint`, `bun run build:web`, `bun run --cwd packages/web test:e2e`                          |
| Website and its documentation | `bun run --cwd packages/site test`, `bun run check:site`, `bun run build:site`, `bun run --cwd packages/site test:e2e` |
| Sessions, recovery or cleanup | The [terminal tests](scripts/README.md#terminal-recovery)                                                              |
| Sign-in                       | `bun run test:onboarding-smoke`                                                                                        |
| Package contents              | `bun run pack:check:fast`, after `bun run build:web`                                                                   |
| Dependencies                  | `bun run security:deps`, which needs the network                                                                       |

The browser tests need Chromium: `./node_modules/.bin/playwright install chromium`, or set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`.

## Documentation

- The user guide is in `packages/site/src/content/docs`. A new page also needs a link in [`DocsLayout.astro`](packages/site/src/layouts/DocsLayout.astro).
- `docs/` has the details that the guide leaves out.
- Write each fact in one place and link to it. Check commands, options, routes and defaults against the code.
- Use short, plain sentences.

To report a vulnerability, follow [SECURITY.md](SECURITY.md) and do not open a public issue.
