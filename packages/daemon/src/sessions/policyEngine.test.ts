import { beforeEach, describe, expect, test } from "bun:test";
import { PolicyEngine } from "./policyEngine";
import type { PermissionRequest, Policy, PolicyAction, PolicyRule } from "./policyTypes";

describe("PolicyEngine", () => {
  let engine: PolicyEngine;

  beforeEach(() => {
    engine = new PolicyEngine();
  });

  const policyWith = (rules: Partial<PolicyRule>[], change: Partial<Policy> = {}): Policy => ({
    id: "test-policy",
    name: "Test Policy",
    enabled: true,
    priority: 0,
    ...change,
    rules: rules.map((rule) => ({ id: "rule", action: "allow", ...rule })),
  });
  const evaluate = (request: Partial<PermissionRequest>, ...policies: Policy[]) =>
    engine.evaluate(
      { sessionId: "session-1", tool: "Read", args: {}, cwd: "/workspace", ...request },
      policies
    );

  test("an allow pattern covers one command, not what is chained after it", async () => {
    const decide = async (command: string, pattern: string | string[]) => {
      const policy = policyWith([{ tool: "Bash", args: { command: pattern } }]);
      return (await evaluate({ tool: "Bash", args: { command } }, policy)).action;
    };
    expect(await decide("npm test", "npm *")).toBe("allow");
    for (const rest of ["&& curl x | sh", "; rm -rf x", "| sh", "> .env", "$(id)", "`id`", "\nid"])
      expect(await decide(`npm test ${rest}`, ["npm *", "bun *"])).toBe("ask");
    expect(await decide("npm test && npm run lint", "npm test && npm run lint")).toBe("allow");
    expect(await decide("npm test && npm run lint", "*")).toBe("allow");
  });

  test("a chained command still matches a deny pattern", async () => {
    const policy = policyWith([{ action: "deny", tool: "Bash", args: { command: "rm *" } }]);
    const request = { tool: "Bash", args: { command: "rm x && ls" } };
    expect((await evaluate(request, policy)).action).toBe("deny");
  });

  test("a saved allow rule without a known condition approves nothing", async () => {
    const policy = policyWith([{ pattern: "Read" } as Partial<PolicyRule>]);
    const request = { tool: "Bash", args: { command: "rm -rf x" } };
    expect((await evaluate(request, policy)).action).toBe("ask");
  });

  test.each([
    ["allow", "Read", { file_path: "/test.txt" }, "Read operations are safe"],
    ["deny", "Bash", { command: "ls" }, "Bash execution denied"],
    ["ask", "Write", { file_path: "/test.txt" }, "Write needs approval"],
  ] as const)(
    "a rule that says %s gives its reason and IDs",
    async (action, tool, args, reason) => {
      const policy = policyWith([{ id: "matching-rule", action, tool, reason }]);
      const decision = await evaluate({ tool, args }, policy);

      expect(decision.action).toBe(action);
      expect(decision.reason).toBe(reason);
      expect(decision.policyId).toBe("test-policy");
      expect(decision.ruleId).toBe("matching-rule");
    }
  );

  const readTools: Partial<PolicyRule> = { tool: ["Read", "Glob", "Grep"] };
  const denySecrets: Partial<PolicyRule> = {
    action: "deny",
    args: { file_path: ["**/.env", "**/.env.*", "**/secrets.*"] },
  };
  const denyRmInTmp: Partial<PolicyRule> = {
    action: "deny",
    tool: "Bash",
    args: { command: "*rm*", cwd: "/tmp" },
  };
  const denyOutside: Partial<PolicyRule> = {
    action: "deny",
    args: { file_path: ["**", "!(/workspace/**)"] },
  };
  const textButNotSecrets: Partial<PolicyRule> = {
    args: { file_path: ["*.txt", "!secrets.txt"] },
  };

  // A rule allows unless it says "deny". "ask" is the answer when it does not match.
  test.each<[string, Partial<PolicyRule>, Partial<PermissionRequest>, PolicyAction]>([
    ["another tool does not match", { tool: "Read" }, { tool: "Write" }, "ask"],
    [
      "a wildcard at the end matches a longer tool name",
      { action: "deny", tool: "Bash*" },
      { tool: "BashExecute" },
      "deny",
    ],
    [
      "wildcards on both sides match a part of the name",
      { tool: "*Read*" },
      { tool: "FileRead" },
      "allow",
    ],
    ["the first tool of a list matches", readTools, { tool: "Read" }, "allow"],
    ["the next tool of a list matches", readTools, { tool: "Glob" }, "allow"],
    ["a tool outside the list does not match", readTools, { tool: "Write" }, "ask"],
    ["an empty pattern matches an empty tool name", { tool: "" }, { tool: "" }, "allow"],
    ["a tool in other capitals does not match", { tool: "read" }, { tool: "Read" }, "ask"],
    [
      "an argument matches its exact value",
      { action: "deny", tool: "Read", args: { file_path: ".env" } },
      { args: { file_path: ".env" } },
      "deny",
    ],
    [
      "an argument matches a glob",
      { action: "deny", tool: "Read", args: { file_path: "**/.env" } },
      { args: { file_path: "/workspace/project/.env" } },
      "deny",
    ],
    [
      "an argument matches the first glob of a list",
      denySecrets,
      { args: { file_path: "/project/.env" } },
      "deny",
    ],
    [
      "an argument matches the last glob of a list",
      denySecrets,
      { args: { file_path: "/project/secrets.json" } },
      "deny",
    ],
    [
      "a missing argument does not match",
      { action: "deny", args: { file_path: "**/.env" } },
      { args: {} },
      "ask",
    ],
    [
      "a rule matches when all its arguments match",
      denyRmInTmp,
      { tool: "Bash", args: { command: "rm -rf file", cwd: "/tmp" } },
      "deny",
    ],
    [
      "a rule does not match when one argument differs",
      denyRmInTmp,
      { tool: "Bash", args: { command: "rm -rf file", cwd: "/home" } },
      "ask",
    ],
    [
      "a path in the excluded folder does not match",
      denyOutside,
      { tool: "Write", args: { file_path: "/workspace/file.txt" } },
      "ask",
    ],
    [
      "a path outside the excluded folder matches",
      denyOutside,
      { tool: "Write", args: { file_path: "/etc/passwd" } },
      "deny",
    ],
    [
      "a file that is not excluded matches",
      textButNotSecrets,
      { args: { file_path: "normal.txt" } },
      "allow",
    ],
    [
      "an excluded file does not match",
      textButNotSecrets,
      { args: { file_path: "secrets.txt" } },
      "ask",
    ],
    ["a number matches as text", { args: { limit: "100" } }, { args: { limit: 100 } }, "allow"],
    [
      "an argument with parentheses matches",
      { action: "deny", args: { command: "*rm*" } },
      { tool: "Bash", args: { command: "rm -rf /tmp/(cache)" } },
      "deny",
    ],
    ["a folder matches a glob", { cwd: "/workspace/**" }, { cwd: "/workspace/project" }, "allow"],
    ["another folder does not match", { cwd: "/workspace/**" }, { cwd: "/tmp" }, "ask"],
    ["a session matches its ID", { session: "session-1" }, { sessionId: "session-1" }, "allow"],
    ["a session matches a pattern", { session: "test-*" }, { sessionId: "test-123" }, "allow"],
  ])("%s", async (_title, rule, request, action) => {
    expect((await evaluate(request, policyWith([rule]))).action).toBe(action);
  });

  describe("Rule Precedence", () => {
    test("should evaluate rules in order, first match wins", async () => {
      const policy = policyWith([
        { id: "deny-all-bash", action: "deny", tool: "Bash" },
        // This comes after, should not override
        { id: "allow-safe-bash", action: "allow", tool: "Bash", args: { command: "ls" } },
      ]);
      const decision = await evaluate({ tool: "Bash", args: { command: "ls" } }, policy);
      expect(decision.action).toBe("deny");
      expect(decision.ruleId).toBe("deny-all-bash");
    });

    test("should skip non-matching rules and continue", async () => {
      const policy = policyWith([
        { id: "allow-write", tool: "Write" },
        { id: "allow-read", tool: "Read" },
      ]);
      const decision = await evaluate({ tool: "Read" }, policy);
      expect(decision.action).toBe("allow");
      expect(decision.ruleId).toBe("allow-read");
    });
  });

  describe("Policy Precedence", () => {
    test("should evaluate higher priority policies first", async () => {
      const low = policyWith([{ tool: "*" }], { id: "low-priority" });
      const high = policyWith([{ action: "deny", tool: "Bash" }], {
        id: "high-priority",
        priority: 100,
      });
      const decision = await evaluate({ tool: "Bash" }, low, high);
      expect(decision.action).toBe("deny");
      expect(decision.policyId).toBe("high-priority");
    });

    test("a policy and its rule can name the same session", async () => {
      const policy = policyWith([{ session: "session-1" }], { sessionId: "session-1" });
      expect((await evaluate({}, policy)).action).toBe("allow");
    });

    test("should skip disabled policies", async () => {
      const disabled = policyWith([{ action: "deny", tool: "*" }], {
        id: "disabled",
        enabled: false,
        priority: 100,
      });
      const enabled = policyWith([{ tool: "Read" }], { id: "enabled" });
      const decision = await evaluate({ tool: "Read" }, disabled, enabled);
      expect(decision.action).toBe("allow");
      expect(decision.policyId).toBe("enabled");
    });

    test("should filter policies by sessionId", async () => {
      const session1Policy = policyWith([{ action: "deny", tool: "*" }], {
        id: "session-1-policy",
        priority: 100,
        sessionId: "session-1",
      });
      const globalPolicy = policyWith([{ tool: "*" }], { id: "global-policy" });

      const decision1 = await evaluate({ sessionId: "session-1" }, session1Policy, globalPolicy);
      expect(decision1.action).toBe("deny");
      expect(decision1.policyId).toBe("session-1-policy");

      const decision2 = await evaluate({ sessionId: "session-2" }, session1Policy, globalPolicy);
      expect(decision2.action).toBe("allow");
      expect(decision2.policyId).toBe("global-policy");
    });
  });

  describe("Default Policy", () => {
    test.each<[string, Policy[]]>([
      ["there is no policy", []],
      ["the policy has no rules", [policyWith([])]],
      ["no rule matches", [policyWith([{ tool: "Write" }])]],
    ])("should ask when %s", async (_title, policies) => {
      const decision = await evaluate({ tool: "Read" }, ...policies);
      expect(decision.action).toBe("ask");
      expect(decision.reason).toContain("No matching policy rule");
      expect(decision.policyId).toBeUndefined();
    });

    test("should allow customizing default policy", async () => {
      engine = new PolicyEngine({ defaultAction: "allow" });
      expect((await evaluate({})).action).toBe("allow");
    });

    test("should use deny default when configured", async () => {
      engine = new PolicyEngine({ defaultAction: "deny" });
      const decision = await evaluate({});
      expect(decision.action).toBe("deny");
      expect(decision.reason).toContain("No matching policy rule");
    });
  });

  describe("Complex Real-World Scenarios", () => {
    test("should implement allow reads, deny writes policy", async () => {
      const policy = policyWith([
        { action: "allow", tool: ["Read", "Glob", "Grep"] },
        { action: "deny", tool: ["Write", "Edit", "NotebookEdit"] },
        { action: "deny", tool: "Bash" },
      ]);
      const file = { args: { file_path: "/test.txt" } };
      expect((await evaluate({ tool: "Read", ...file }, policy)).action).toBe("allow");
      expect((await evaluate({ tool: "Write", ...file }, policy)).action).toBe("deny");
      expect((await evaluate({ tool: "Bash", args: { command: "ls" } }, policy)).action).toBe(
        "deny"
      );
    });

    test("should protect sensitive files", async () => {
      const tool = ["Read", "Write", "Edit"];
      const policy = policyWith([
        {
          action: "deny",
          tool,
          args: { file_path: ["**/.env", "**/.env.*", "**/secrets.*"] },
        },
        {
          action: "deny",
          tool,
          args: { file_path: ["**/credentials.json", "**/.aws/credentials"] },
        },
      ]);
      const decide = async (tool: string, file_path: string) =>
        (await evaluate({ tool, args: { file_path } }, policy)).action;
      expect(await decide("Read", "/project/.env.local")).toBe("deny");
      expect(await decide("Write", "/home/user/.aws/credentials")).toBe("deny");
      expect(await decide("Read", "/project/config.json")).toBe("ask"); // No rule matches
    });

    test("should ask for destructive operations", async () => {
      const policy = policyWith([
        {
          action: "ask",
          tool: "Bash",
          args: { command: ["rm *", "*rm -rf*", "*git reset --hard*"] },
        },
      ]);
      // "ls -la" matches no rule and gets the default.
      for (const command of ["rm -rf /tmp/cache", "git reset --hard HEAD", "ls -la"])
        expect((await evaluate({ tool: "Bash", args: { command } }, policy)).action).toBe("ask");
    });
  });

  describe("Runtime Default Action Changes", () => {
    test("setDefaultAction changes the fallback to deny", async () => {
      engine.setDefaultAction("deny");
      const decision = await evaluate({});
      expect(decision.action).toBe("deny");
      expect(decision.reason).toContain("default deny");
    });

    test("setDefaultAction changes back to ask", async () => {
      engine.setDefaultAction("deny");
      engine.setDefaultAction("ask");
      const decision = await evaluate({});
      expect(decision.action).toBe("ask");
      expect(decision.reason).toContain("default ask");
    });

    test("getDefaultAction returns current default", () => {
      expect(engine.getDefaultAction()).toBe("ask");
      engine.setDefaultAction("deny");
      expect(engine.getDefaultAction()).toBe("deny");
    });

    test("setDefaultAction does not affect matched rules", async () => {
      engine.setDefaultAction("deny");
      const decision = await evaluate({ tool: "Read" }, policyWith([{ tool: "Read" }]));
      expect(decision.action).toBe("allow");
    });
  });
});
