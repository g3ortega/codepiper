import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { EventBus } from "@codepiper/core";
import { handleHookEvent } from "../api/hooks";
import { Database } from "../db/db";
import { readClaudeState } from "./claudeTurn";
import { clearWaitingOnReply } from "./claudeWaiting";
import { SessionManager } from "./sessionManager";
import type { PaneState } from "./tmuxSession";

// Hook order and fields recorded from Claude Code 2.1.358.
describe("what a Claude Code session does now", () => {
  const id = crypto.randomUUID();
  let db: Database;
  let eventBus: EventBus;
  let manager: SessionManager;
  let pane: PaneState;
  let screen: string;

  beforeEach(async () => {
    pane = undefined;
    screen = "";
    db = new Database(":memory:");
    await db.init();
    eventBus = new EventBus();
    manager = new SessionManager(db, eventBus);
    db.updateDaemonSettings({ notificationsEnabled: true });
    register(id, "claude-code");
  });
  afterEach(() => db.close());

  function register(session: string, provider: string) {
    db.createSession({ id: session, provider, cwd: "/work", status: "RUNNING" });
    const terminal = {
      closed: false,
      write() {},
      readPaneState: async () => pane,
      captureVisiblePane: async () => screen,
    };
    manager.registerSession(db.getSession(session) as any, terminal as any);
  }

  async function hook(event: string, data: object = {}) {
    const body = JSON.stringify({ sessionId: id, event, data: { session_id: id, ...data } });
    const request = new Request("http://localhost/hooks/claude", { method: "POST", body });
    const response = await handleHookEvent(request, { db, eventBus, sessionManager: manager });
    expect(response.status).toBe(200);
    // Two hooks never share a millisecond. Each one starts a process.
    await Bun.sleep(2);
  }

  const now = () => manager.getSession(id);
  const state = () => {
    const live = now()?.activity;
    const saved = db.getSession(id);
    if (saved && live && live.state !== "waiting") {
      const { turn } = readClaudeState(db, saved);
      expect(turn?.state ?? "unknown", "a restarted daemon must agree").toBe(live.state as any);
    }
    return live?.state;
  };

  function line(type: string, message: object, timestamp = new Date()) {
    const event = { sessionId: id, source: "transcript" as const, type, timestamp };
    const payload = {
      type,
      timestamp: timestamp.toISOString(),
      message: { role: type, ...message },
    };
    db.insertEvent({ ...event, payload });
    manager.followClaude(id, { ...event, payload });
  }

  test("a turn works, ends at once and says when that began", async () => {
    expect(state()).toBe("unknown");
    await hook("SessionStart", { source: "startup", model: "claude-opus-5-6" });
    expect(state()).toBe("ready");
    await hook("UserPromptSubmit", { prompt_id: "a", prompt: "private text" });
    expect(state()).toBe("working");
    expect(JSON.stringify(db.getEventsBySessionId(id))).not.toContain("private text");
    await hook("SessionStart", { source: "compact" });
    expect(state()).toBe("working");
    await hook("Stop", { prompt_id: "a", model: "claude-opus-5-6", effort: { level: "high" } });
    const ready = now()?.activity;
    expect(state()).toBe("ready");
    await hook("Notification", { notification_type: "idle_prompt", prompt_id: "a" });
    expect(now()?.status).toBe("NEEDS_INPUT");
    expect(now()?.activity).toEqual(ready);
    await hook("UserPromptSubmit", { prompt_id: "b" });
    expect(now()?.status).toBe("RUNNING");
    expect(state()).toBe("working");
    await hook("StopFailure", { prompt_id: "b", error: "rate_limit" });
    expect(state()).toBe("failed");
  });

  test("a prompt report that arrives after its own turn does not start another", async () => {
    await hook("Stop", { prompt_id: "short" });
    await hook("UserPromptSubmit", { prompt_id: "short" });
    expect(state()).toBe("ready");
    await hook("UserPromptSubmit", { prompt_id: "next" });
    expect(state()).toBe("working");
  });

  test("an interruption ends its own turn, not the one that started after it", async () => {
    await hook("UserPromptSubmit", { prompt_id: "a" });
    await hook("Interrupt", { prompt_id: "a" });
    expect(state()).toBe("ready");
    await hook("UserPromptSubmit", { prompt_id: "b" });
    await hook("UserPromptSubmit", { prompt_id: "c" });
    await hook("Interrupt", { prompt_id: "b" });
    expect(state()).toBe("working");
    expect(db.listSessionNotifications({ sessionId: id })).toEqual([]);
  });

  test("a subagent from an earlier turn does not hide that the session is idle", async () => {
    await hook("Stop", { prompt_id: "b" });
    await hook("SubagentStop", { prompt_id: "a", agent_id: "helper" });
    expect(state()).toBe("ready");
    await hook("Notification", { notification_type: "idle_prompt", prompt_id: "b" });
    expect(now()?.status).toBe("NEEDS_INPUT");
  });

  test("an open question is waiting, and the turn goes on after the answer", async () => {
    await hook("UserPromptSubmit", { prompt_id: "a" });
    const began = now()?.activity?.since;
    await hook("PermissionRequest", { prompt_id: "a", tool_name: "Bash", tool_input: {} });
    expect(state()).toBe("waiting");
    const asked = now()?.activity?.since;
    await hook("Notification", { notification_type: "permission_prompt", prompt_id: "a" });
    expect(now()?.activity?.since).toBe(asked);
    manager.updateSessionStatus(id, "RUNNING");
    expect(now()?.activity).toEqual({ state: "working", since: String(began) });
  });

  test("the transcript shows an interruption and a turn that no hook reported", async () => {
    await hook("UserPromptSubmit", { prompt_id: "a" });
    line("assistant", { stop_reason: "end_turn" }, new Date(Date.now() - 5000));
    expect(state()).toBe("working");
    line("user", { content: [{ type: "text", text: "[Request interrupted by user]" }] });
    expect(state()).toBe("ready");
    await Bun.sleep(2);
    line("assistant", { stop_reason: "tool_use" });
    expect(state()).toBe("working");
    await Bun.sleep(2);
    line("user", { content: [{ type: "tool_result", content: "ok" }] });
    line("assistant", { stop_reason: "end_turn" });
    expect(state()).toBe("ready");
  });

  test("reports the model and effort of the main conversation", async () => {
    await hook("SessionStart", { source: "startup", model: "opus" });
    expect(now()?.observed).toMatchObject({ model: "opus" });
    await hook("Stop", { model: "opus", effort: { level: "high" } });
    await hook("PermissionRequest", {
      agent_id: "helper",
      model: "haiku",
      effort: { level: "low" },
      tool_name: "Bash",
      tool_input: {},
    });
    expect(state()).toBe("waiting");
    expect(now()?.observed).toMatchObject({ model: "opus", effort: "high" });
    await hook("SessionStart", { source: "clear", model: "sonnet" });
    expect(now()?.observed).toEqual({ model: "sonnet", at: expect.any(String) });
  });

  test("a copy of the conversation in the background leaves this session alone", async () => {
    const copy = { session_id: crypto.randomUUID(), transcript_path: "/tmp/copy.jsonl" };
    await hook("SessionStart", { source: "startup", transcript_path: "/tmp/main.jsonl" });
    await hook("UserPromptSubmit", { prompt_id: "a" });
    const before = now();
    await hook("SessionStart", { ...copy, source: "fork" });
    for (const [event, data] of [
      ["UserPromptSubmit", {}],
      ["PermissionRequest", { tool_name: "Bash", tool_input: {} }],
      ["Stop", { model: "haiku" }],
      ["Notification", { notification_type: "idle_prompt" }],
    ] as const)
      await hook(event, { ...copy, prompt_id: "copied", ...data });
    expect(now()).toEqual(before as any);
    expect(state()).toBe("working");
    expect(db.getSession(id)?.transcriptPath).toBe("/tmp/main.jsonl");
    expect(db.listSessionNotifications({ sessionId: id })).toEqual([]);

    // /branch reports the same source, but it moves this terminal.
    const branch = { session_id: crypto.randomUUID(), transcript_path: "/tmp/branch.jsonl" };
    await hook("SessionStart", { ...branch, source: "fork", prompt_id: "b" });
    expect(state()).toBe("ready");
    expect(now()?.metadata?.providerSession).toMatchObject({ id: branch.session_id });
    await manager.stopTranscriptTailer(id);
  });

  test("the conversation that the left arrow moves to the background stays this session's", async () => {
    const start = { source: "startup", transcript_path: "/tmp/main.jsonl" };
    await hook("SessionStart", start);
    await hook("UserPromptSubmit", { prompt_id: "a" });
    const moved = { session_id: crypto.randomUUID(), transcript_path: "/tmp/moved.jsonl" };
    const move = { type: "continued-in", continuedInSessionId: moved.session_id };
    db.insertEvent({ sessionId: id, source: "transcript", type: move.type, payload: move });
    await hook("SessionStart", { ...moved, source: "fork" });
    // Claude keeps a process ready for the next task of its list.
    await hook("SessionStart", {
      ...start,
      session_id: crypto.randomUUID(),
      transcript_path: "/tmp/spare.jsonl",
      agent_type: "claude",
    });
    const job = `claude-background:${moved.session_id.slice(0, 8)}`;
    expect(now()?.metadata?.providerSession).toEqual({
      id: moved.session_id,
      parentId: id,
      mode: "resume",
      source: job,
    });
    expect(db.getSession(id)?.transcriptPath).toBe(moved.transcript_path);
    await hook("PermissionRequest", { ...moved, tool_name: "Bash", tool_input: {} });
    expect(state()).toBe("waiting");
    const cleared = { session_id: crypto.randomUUID(), source: "clear" };
    await hook("SessionStart", cleared);
    // The job keeps its name, and only that name stops it.
    expect(now()?.metadata?.providerSession).toMatchObject({ id: cleared.session_id, source: job });
    await manager.stopTranscriptTailer(id);
  });

  test("a copy that a person opens counts once its prompt or its question is on the screen", async () => {
    const [copy, other] = Array.from({ length: 2 }, () => ({ session_id: crypto.randomUUID() }));
    const prompt = { ...copy, prompt: "Go on with the first\nand the second", prompt_id: "c" };
    for (const each of [copy, other]) await hook("SessionStart", { ...each, source: "fork" });
    const shown = () => (now()?.metadata?.providerSession as { id?: string } | undefined)?.id;
    screen = "❯ \u001b[1m✻ Go on with the first\u001b[0m\n";
    await hook("UserPromptSubmit", prompt);
    expect(shown()).toBeUndefined();
    screen = "\u001b[2m❯\u00a0\u001b[0mGo on with the first\n  and the second\n";
    await hook("UserPromptSubmit", prompt);
    expect(shown()).toBe(copy.session_id);
    expect(state()).toBe("working");

    const asks = { ...other, notification_type: "permission_prompt" };
    await hook("Notification", asks);
    expect(state()).toBe("working");
    pane = "question";
    await hook("Notification", asks);
    expect(state()).toBe("waiting");
    expect(db.listSessionNotifications({ sessionId: id })).toHaveLength(1);
    expect(shown()).toBe(copy.session_id);
  });

  test("the question of a subagent outlasts the main turn", async () => {
    clearWaitingOnReply({ db, eventBus, sessionManager: manager });
    await hook("UserPromptSubmit", { prompt_id: "a" });
    pane = "question";
    await hook("PermissionRequest", { agent_id: "helper", tool_name: "Bash", tool_input: {} });
    await hook("Stop", { prompt_id: "a", background_tasks: [{ type: "subagent" }] });
    expect(state()).toBe("waiting");
    await hook("Notification", { notification_type: "idle_prompt", prompt_id: "a" });
    expect(state()).toBe("waiting");
    const timestamp = new Date(Date.now() + 1000);
    const message = { role: "user", content: "next" };
    const payload = { type: "user", timestamp: timestamp.toISOString(), promptId: "b", message };
    const reply = {
      sessionId: id,
      source: "transcript" as const,
      type: "user",
      timestamp,
      payload,
    };
    const emit = () => eventBus.emit("session:event", { id: db.insertEvent(reply), ...reply });
    emit();
    await Bun.sleep(2);
    expect(state()).toBe("waiting");
    pane = "input";
    emit();
    await Bun.sleep(2);
    expect(now()?.status).toBe("RUNNING");
  });

  test("a CLI without signals is unknown, and a stopped one has no activity", async () => {
    const codex = crypto.randomUUID();
    register(codex, "codex");
    (manager as any).handlePtyData(codex, "output");
    expect(manager.getSession(codex)?.activity?.state).toBe("unknown");
    (manager as any).handlePtyExit(codex, 0, null);
    expect(manager.getSession(codex)?.activity).toBeUndefined();
    expect(db.listSessionNotifications({ sessionId: codex })).toEqual([]);
  });

  test("a crash raises one alert", () => {
    (manager as any).handlePtyExit(id, 137, null);
    expect(now()?.activity).toBeUndefined();
    const [alert, ...others] = db.listSessionNotifications({ sessionId: id });
    expect(others).toEqual([]);
    expect(alert).toMatchObject({ eventType: "session.crashed", payload: { exitCode: 137 } });
  });
});
