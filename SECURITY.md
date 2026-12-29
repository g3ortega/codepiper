# Security

## Report a vulnerability

Open the repository's **Security** tab on GitHub and choose **Report a vulnerability**. Include the steps, the impact and the version. Do not open a public issue.

Fixes go to `main` and the next release. Older releases do not get them.

## What to protect

- Anyone who can open the Unix socket controls the daemon and can run commands as its user.
- So can anyone who signs in to the dashboard. [Remote access](packages/site/src/content/docs/guides/remote-access/overview.mdx) explains the settings to use before you open it to other devices.
- Policies and worktrees do not isolate a session from the machine. [Security](packages/site/src/content/docs/concepts/security.mdx) explains what each one covers.

## Changes that need a careful review

- Sign-in: `packages/daemon/src/auth`
- Hooks and their secret: `packages/daemon/src/api/hooks.ts`
- Policies and input checks: `packages/daemon/src/sessions`, `packages/daemon/src/api/inputPolicy.ts`
- Encrypted environment sets: `packages/daemon/src/crypto`
- Database migrations: `packages/daemon/src/db`

`bun run security:secrets` looks for committed secrets and `bun run security:deps` for vulnerable dependencies. CI runs both.
