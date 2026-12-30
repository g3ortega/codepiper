# Trace a policy decision

Start with the session ID and the request the provider actually sent. [PolicyEngine.evaluate](policyEngine.ts) takes a [permission request](policyTypes.ts) and an ordered list of policies. It returns an action and, for a match, the policy and rule IDs. The caller decides how to apply the result.

## Which rule wins?

1. [Database.getEffectivePolicies](../db/db.ts) collects enabled session policies, policies in applied sets and global policies. It keeps one copy of each policy ID.
2. The engine skips disabled policies and policies bound to a different session. It evaluates higher numeric priorities first. A session binding only limits scope. A higher-priority global rule can still match first.
3. Within a policy, the first matching rule wins. Every supplied condition must match. Without conditions, `ask` and `deny` match every request in scope. The API rejects an `allow` rule without conditions. If an older database contains one, the engine skips it.
4. When nothing matches, the daemon uses `defaultPolicyAction`, initially `ask`. It also accepts `deny`. A decision of `allow` requires a matching rule.

The [HTTP API](../../../../docs/api/README.md#policies-individual) uses `sessionId: null` for a global policy. Omit `sessionId` when constructing that policy directly in TypeScript.

## Match the request

[The matcher](policyMatcher.ts) compares `tool`, `cwd`, `session` and each key in `args` with [micromatch](https://github.com/micromatch/micromatch) in Bash mode. It compares the supplied strings without resolving paths. Numbers and booleans become strings, objects and arrays become JSON. An argument must exist and have a nonempty string representation.

Each pattern list needs a positive match. A matching exclusion vetoes it. For example, `["Read*", "!ReadArchive"]` matches `ReadFile` and excludes `ReadArchive`. A list containing only `"!ReadArchive"` matches neither.

This rule asks about text input to one provider. Place it before a broader rule if both share the same policy.

```json
{
  "id": "review-input",
  "tool": "terminal_input",
  "args": { "provider": "codex" },
  "action": "ask",
  "reason": "Review terminal input"
}
```

## Check the delivery path

Claude sends `PermissionRequest` only when a tool call needs a decision. Check the [permission mode](https://code.claude.com/docs/en/permission-modes) if a command ran without a hook. An automatic approval inside Claude leaves no CodePiper decision to audit. The [forwarder](../../../cli/src/commands/hook-forward.md) replies to Claude in JSON for allow and deny. Ask leaves standard output empty. Never answer by typing a menu number into a provider terminal.

[Permission hooks](../api/hooks.ts) and [terminal input checks](../api/inputPolicy.ts) build different requests. For input checks, text uses `terminal_input` with `input`, `newline` and `provider`. Keys use `terminal_keys` with `keys` and `provider`. See the [provider capability matrix](../../../../docs/features/provider-capability-matrix.md) for the active channel.

Input checks have no interactive approval prompt. An explicit `ask` like the example above blocks delivery with status `409`. A `deny` gives `403`. If nothing matched and the default is `ask`, the input check allows delivery. Compare the recorded `policyAction` and `effectiveAction` when diagnosing this difference.

Run the matching and input tests from the repository root.

```sh
bun test packages/daemon/src/sessions/policyEngine.test.ts packages/daemon/src/sessions/policyMatcher.test.ts
bun test packages/daemon/src/api/routes.inputPolicy.test.ts packages/daemon/src/db/policyDb.test.ts
```
