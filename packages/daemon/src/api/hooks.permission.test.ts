import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { EventBus } from "@codepiper/core";
import { Database } from "../db/db";
import { AuditLogger } from "../sessions/auditLogger";
import { PolicyEngine } from "../sessions/policyEngine";
import type { PolicyRule } from "../sessions/policyTypes";
import { SessionManager } from "../sessions/sessionManager";
import { type HookContext, handleHookEvent } from "./hooks";

// The fields Claude Code 2.1.358 sends when it is about to ask for permission.
const request = {
  session_id: "8de3a592-234e-4b4b-9f39-106f8f0d7f68",
  permission_mode: "default",
  hook_event_name: "PermissionRequest",
  tool_name: "Bash",
  tool_input: { command: "rm -rf node_modules", description: "Remove packages" },
};

describe("Claude permission requests", () => {
  const sessionId = "permission-test";
  let db: Database;
  let ctx: HookContext;
  let sendKeys: ReturnType<typeof mock>;

  beforeEach(async () => {
    db = new Database(":memory:");
    await db.init();
    db.createSession({ id: sessionId, provider: "claude-code", cwd: "/work", status: "RUNNING" });
    const eventBus = new EventBus();
    const sessionManager = new SessionManager(db, eventBus);
    sendKeys = mock(async () => {});
    sessionManager.sendKeys = sendKeys;
    const session = db.getSession(sessionId);
    if (!session) throw new Error("Missing test session");
    sessionManager.registerSession(session, { closed: false, pid: 1 } as any);
    ctx = {
      db,
      eventBus,
      sessionManager,
      policyEngine: new PolicyEngine({ defaultAction: "ask" }),
      auditLogger: new AuditLogger(db),
    };
  });

  // Every prompt has its own options. Typing "2" once meant "always allow" to Claude.
  afterEach(() => {
    expect(sendKeys).not.toHaveBeenCalled();
    db.close();
  });

  function policy(...rules: Omit<PolicyRule, "id">[]) {
    db.createPolicy({
      name: "Example",
      enabled: true,
      priority: 1,
      sessionId,
      rules: rules.map((rule, index) => ({ id: `rule-${index}`, ...rule })),
    });
  }

  async function ask(data: object = request, context = ctx) {
    const response = await handleHookEvent(
      new Request("http://localhost/hooks/claude", {
        method: "POST",
        body: JSON.stringify({ sessionId, event: "PermissionRequest", data }),
      }),
      context
    );
    expect(response.status).toBe(200);
    return response.json();
  }

  test("matches rules against the tool and the input Claude sends", async () => {
    policy(
      { action: "allow", tool: "Bash", args: { command: "git status*" }, reason: "Only reads" },
      { action: "deny", tool: "Bash", args: { command: "rm *" }, reason: "Removes files" }
    );
    expect(await ask()).toEqual({
      decision: "deny",
      allow: false,
      message: "Removes files",
      denialMessage: "Removes files",
    });
    expect(await ask({ ...request, tool_input: { command: "git status --short" } })).toMatchObject({
      decision: "allow",
      allow: true,
    });
    expect(await ask({ ...request, tool_name: "Edit", tool_input: {} })).toMatchObject({
      decision: "ask",
    });

    const saved = db.getPolicyDecisionsBySessionId(sessionId);
    expect(saved.map((row) => [row.toolName, row.decision]).sort()).toEqual([
      ["Bash", "allow"],
      ["Bash", "deny"],
      ["Edit", "ask"],
    ]);
    expect(saved.find((row) => row.decision === "deny")?.args).toEqual(request.tool_input);
    const [event] = db.getEventsBySessionId(sessionId);
    expect(event.payload).toMatchObject({ tool_name: "Bash", policyAction: "deny" });
  });

  test("dangerous mode allows the request and records the tool it allowed", async () => {
    policy({ action: "deny", tool: "*" });
    db.updateSession(sessionId, { metadata: { security: { dangerousMode: true } } });
    expect(await ask()).toMatchObject({ decision: "allow" });
    const [saved] = db.getPolicyDecisionsBySessionId(sessionId);
    expect(saved).toMatchObject({ toolName: "Bash", decision: "allow" });
    expect(saved.reason).toContain("Dangerous mode");
  });

  test("leaves the choice to the person when there is no policy to apply", async () => {
    expect(await ask()).toMatchObject({ decision: "ask" });
    expect(await ask({})).toMatchObject({ decision: "ask" });
    const { policyEngine: _, auditLogger: __, ...bare } = ctx;
    expect(await ask(request, bare)).toEqual({ decision: "ask", allow: false });
  });
});
