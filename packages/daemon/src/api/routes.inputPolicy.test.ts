import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { EventBus } from "@codepiper/core";
import { Database } from "../db/db";
import { PolicyEngine } from "../sessions/policyEngine";
import type { PolicyRule } from "../sessions/policyTypes";
import { PromptBlockedError } from "../sessions/sessionManager";
import type { RouteContext } from "./routes";
import { handleSendKeys, handleSendText, handleSetSessionPolicy } from "./routes";

describe("input preflight policy for no-hook providers", () => {
  let db: Database;
  let eventBus: EventBus;
  let policyEngine: PolicyEngine;

  beforeEach(async () => {
    db = new Database(":memory:");
    await db.init();
    eventBus = new EventBus();
    policyEngine = new PolicyEngine({ defaultAction: "ask" });
  });

  afterEach(() => {
    db.close();
    mock.restore();
  });

  function createContext(sendTextMock: ReturnType<typeof mock>): RouteContext {
    const sessionManager = {
      sendText: sendTextMock,
      sendKeys: mock(async () => {}),
      getSession: mock(() => undefined),
    } as any;

    return { sessionManager, db, eventBus, policyEngine };
  }

  function session(provider: "codex" | "opencode", metadata?: Record<string, unknown>) {
    const id = crypto.randomUUID();
    db.createSession({ id, provider, cwd: "/tmp", status: "RUNNING", metadata });
    return id;
  }

  function policy(sessionId: string, ...rules: PolicyRule[]) {
    db.createPolicy({
      id: "input-policy",
      name: "Check terminal input",
      enabled: true,
      priority: 100,
      sessionId,
      rules,
    });
  }

  function request(path: string, body: object) {
    return new Request(`http://localhost${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  test("reports whether a prompt reached the terminal and requires a boolean newline", async () => {
    const id = crypto.randomUUID();
    db.createSession({ id, provider: "claude-code", cwd: "/tmp", status: "NEEDS_PERMISSION" });
    const send = mock(async () => {
      throw new PromptBlockedError(true);
    });
    const ctx = createContext(send);
    const post = (newline: unknown) =>
      handleSendText(request(`/sessions/${id}/send`, { text: "new prompt", newline }), ctx, id);
    expect((await post("false")).status).toBe(400);
    expect(send).not.toHaveBeenCalled();
    const res = await post(true);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "waiting_for_permission", textDelivered: true });
    expect(send).toHaveBeenCalledWith(id, "new prompt", { submit: true });
    expect(ctx.sessionManager.sendKeys).not.toHaveBeenCalled();
  });

  test("typed terminal characters skip the prompt checks but not the input policy", async () => {
    const id = crypto.randomUUID();
    db.createSession({ id, provider: "claude-code", cwd: "/tmp", status: "NEEDS_PERMISSION" });
    const send = mock(async () => {});
    const post = (body: object) =>
      handleSendText(request(`/sessions/${id}/send`, body), createContext(send), id);
    expect((await post({ text: "\r", raw: true })).status).toBe(200);
    expect(send).toHaveBeenCalledWith(id, "\r", undefined);
    expect((await post({ text: "x", raw: "yes" })).status).toBe(400);
    expect((await post({ text: "x", raw: true, newline: true })).status).toBe(400);
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("allows codex input when no policy matches and default action is ask", async () => {
    const sessionId = session("codex");
    const sendTextMock = mock(async () => {});
    const ctx = createContext(sendTextMock);

    const req = request(`/sessions/${sessionId}/send`, { text: "ls -la", newline: false });
    const res = await handleSendText(req, ctx, sessionId);
    expect(res.status).toBe(200);
    expect(sendTextMock).toHaveBeenCalledTimes(1);

    const decisions = db.getPolicyDecisionsBySessionId(sessionId);
    expect(decisions.length).toBe(1);
    expect(decisions[0].decision).toBe("ask");

    const events = db.getEventsBySessionId(sessionId);
    expect(events.some((evt) => evt.type === "InputPolicyDecision")).toBe(true);
  });

  test("blocks codex input when policy denies", async () => {
    const sessionId = session("codex");
    policy(sessionId, {
      id: "rule-deny-rm",
      action: "deny",
      tool: "terminal_input",
      args: { input: "*rm -rf*" },
      reason: "Destructive command blocked",
    });

    const sendTextMock = mock(async () => {});
    const ctx = createContext(sendTextMock);

    const req = request(`/sessions/${sessionId}/send`, { text: "rm -rf /", newline: true });
    const res = await handleSendText(req, ctx, sessionId);
    expect(res.status).toBe(403);
    expect(sendTextMock).not.toHaveBeenCalled();

    const body = await res.json();
    expect(body.error).toContain("Destructive command blocked");

    const decisions = db.getPolicyDecisionsBySessionId(sessionId);
    expect(decisions.length).toBe(1);
    expect(decisions[0].decision).toBe("deny");
  });

  // The route does not check the type of `enabled`. Whatever counts as true has to keep the policy on.
  test.each([true, 2, "yes"])(
    "a session policy with enabled %p applies after each save",
    async (enabled) => {
      const sessionId = session("codex");
      const ctx = createContext(mock(async () => {}));
      ctx.sessionManager.getSession = () => db.getSession(sessionId) as any;
      const rules = [{ id: "block-text", action: "deny", tool: "terminal_input" }];
      for (const action of ["created", "updated"]) {
        const body = request("/policy", { policy: { name: "Block text", enabled, rules } });
        const saved = await handleSetSessionPolicy(body, ctx, sessionId);
        expect(await saved.json()).toMatchObject({ success: true, action });
        const sent = await handleSendText(request("/send", { text: "test" }), ctx, sessionId);
        expect(sent.status).toBe(403);
      }
      expect(ctx.sessionManager.sendText).not.toHaveBeenCalled();
    }
  );

  test("enforces OpenCode input policies even with stale dangerous mode metadata", async () => {
    const sessionId = session("opencode", { security: { dangerousMode: true } });
    policy(
      sessionId,
      { id: "block-text", action: "deny", tool: "terminal_input" },
      { id: "ask-keys", action: "ask", tool: "terminal_keys" }
    );
    const ctx = createContext(mock(async () => {}));
    const text = await handleSendText(request("/send", { text: "test" }), ctx, sessionId);
    const keys = await handleSendKeys(request("/keys", { keys: ["enter"] }), ctx, sessionId);
    expect(text.status).toBe(403);
    expect(keys.status).toBe(409);
    expect((await keys.json()).provider).toBe("opencode");
    expect(ctx.sessionManager.sendText).not.toHaveBeenCalled();
    expect(ctx.sessionManager.sendKeys).not.toHaveBeenCalled();
    expect(db.getPolicyDecisionsBySessionId(sessionId)).toHaveLength(2);
  });

  test("skips input preflight policy when dangerous mode is enabled", async () => {
    const sessionId = session("codex", { security: { dangerousMode: true } });
    policy(sessionId, {
      id: "rule-deny-all",
      action: "deny",
      tool: "terminal_input",
      reason: "Should be bypassed in dangerous mode",
    });

    const sendTextMock = mock(async () => {});
    const ctx = createContext(sendTextMock);

    const req = request(`/sessions/${sessionId}/send`, { text: "rm -rf /", newline: true });
    const res = await handleSendText(req, ctx, sessionId);
    expect(res.status).toBe(200);
    expect(sendTextMock).toHaveBeenCalledTimes(1);

    const decisions = db.getPolicyDecisionsBySessionId(sessionId);
    expect(decisions.length).toBe(0);
  });

  test("blocks codex key input when policy denies terminal_keys", async () => {
    const sessionId = session("codex");
    policy(sessionId, {
      id: "rule-deny-enter",
      action: "deny",
      tool: "terminal_keys",
      args: { keys: '*"enter"*' },
      reason: "Enter key blocked",
    });

    const ctx = createContext(mock(async () => {}));
    const req = request(`/sessions/${sessionId}/keys`, { keys: ["enter"] });
    const res = await handleSendKeys(req, ctx, sessionId);
    expect(res.status).toBe(403);
    expect(ctx.sessionManager.sendKeys).not.toHaveBeenCalled();

    const body = await res.json();
    expect(body.error).toContain("Enter key blocked");

    const decisions = db.getPolicyDecisionsBySessionId(sessionId);
    expect(decisions.length).toBe(1);
    expect(decisions[0].toolName).toBe("terminal_keys");
  });
});
