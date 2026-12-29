# Test CLI changes

Run from the repository root after `bun install --frozen-lockfile`. Use a disposable home, socket, database and tmux server for manual tests. Starting a daemon can migrate a database and apply a cutoff inherited from your shell.

## Pick a test

| Change                                                 | Check                                                     |
| ------------------------------------------------------ | --------------------------------------------------------- |
| Help, version, command dispatch                        | `bun test packages/cli/src/main.test.ts`                  |
| Arguments, socket selection, JSON output               | `bun test packages/cli/src/commands`                      |
| Resolving short IDs and searching history              | `bun test packages/cli/src/commands/history.test.ts`      |
| Hook forwarding                                        | `bun test packages/cli/src/commands/hook-forward.test.ts` |
| Reading an old database without starting the daemon    | `bun run test:retention-smoke`                            |
| An actual process, terminal input and restarts         | `bun run test:terminal-smoke`                             |
| Provider arguments, history retention and draft safety | `bun run test:models-smoke`                               |
| Losing and recovering a parallel launch                | `bun run test:parallel-smoke`                             |

The smoke scripts create isolated fixtures. They exercise terminal behavior without a provider subscription. The [script guide](../../scripts/README.md) distinguishes them from commands that can start an installed provider.

## Test a new command

1. Parse arguments without opening a socket. Test missing values, repeated flags, unknown options and the end-of-options marker if the command accepts free text.
2. Use a temporary socket and assert the method, path and body. Include unavailable, partial and malformed replies. Ensure a failed read cannot trigger a second mutation.
3. Check what a caller can pipe. Keep status messages out of JSON output. A hook can interpret standard output as instructions.
4. Run `bun run check`. If the packaged CLI changed, run `bun run pack:smoke:full` and check the version outside the checkout.

The [history tests](src/commands/history.test.ts) show a local fixture with two matching ID prefixes. The [launch tests](src/commands/sessions.test.ts) cover a lost creation reply.
