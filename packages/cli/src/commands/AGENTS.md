# CLI commands

Follow the root [AGENTS.md](../../../../AGENTS.md) first.

- Commands talk to the daemon through `lib/api.ts`. Resolve a session with `resolveSessionId` and other records with `recordId`, so every ID and name that a list prints also works as input.
- `hook-forward` prints a decision only for `allow` and `deny`, and exits 0 for both. It prints nothing for `ask` or for other events, because Claude Code can add hook output to the conversation.
- Follow mode in `logs` must neither skip nor repeat an event.
- Never print a secret, a prompt or a token in an error.

Run `bun test packages/cli/src/commands` after a change.
