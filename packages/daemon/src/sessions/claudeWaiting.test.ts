import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { EventBus } from "@codepiper/core";
import { handleHookEvent } from "../api/hooks";
import { Database } from "../db/db";
import { clearWaitingOnReply } from "./claudeWaiting";

// Fields and wording recorded from Claude Code 2.1.358.
const permission = {
  hook_event_name: "Notification",
  prompt_id: "turn-1",
  message: "Claude needs your permission",
  notification_type: "permission_prompt",
};
const idle = {
  ...permission,
  message: "Claude is waiting for your input",
  notification_type: "idle_prompt",
};
const stop = { hook_event_name: "Stop", prompt_id: "turn-1", stop_hook_active: false };

describe("Claude waiting for a person", () => {
  const id = "waiting";
  let db: Database;
  let eventBus: EventBus;

  beforeEach(async () => {
    db = new Database(":memory:");
    await db.init();
    db.createSession({ id, provider: "claude-code", cwd: "/work", status: "RUNNING" });
    db.updateDaemonSettings({ notificationsEnabled: true });
    eventBus = new EventBus();
    clearWaitingOnReply({ db, eventBus });
  });
  afterEach(() => db.close());

  const status = () => db.getSession(id)?.status;
  const alerts = () =>
    db
      .listSessionNotifications({ sessionId: id })
      .map((alert) => alert.eventType)
      .reverse();

  async function hook(data: { hook_event_name: string; [key: string]: unknown }) {
    const response = await handleHookEvent(
      new Request("http://localhost/hooks/claude", {
        method: "POST",
        body: JSON.stringify({ sessionId: id, event: data.hook_event_name, data }),
      }),
      { db, eventBus }
    );
    expect(response.status).toBe(200);
  }

  function transcript(type: string, secondsFromNow: number, fields: object = {}) {
    const timestamp = new Date(Date.now() + secondsFromNow * 1000).toISOString();
    const payload = {
      type,
      timestamp,
      isSidechain: false,
      message: { role: type, content: "next" },
      ...fields,
    };
    const record = { sessionId: id, source: "transcript" as const, type, payload };
    eventBus.emit("session:event", { id: db.insertEvent(record), ...record });
  }

  const use = (id: string) => ({ type: "tool_use", id, name: "Bash", input: { command: id } });
  const result = (tool_use_id: string) => ({ type: "tool_result", tool_use_id, content: "ok" });
  const assistant = (...ids: string[]) =>
    transcript("assistant", -1, { message: { role: "assistant", content: ids.map(use) } });
  const reply = (content: unknown, promptId = "turn-1") =>
    transcript("user", 1, { promptId, message: { role: "user", content } });

  test("permission stays open until the current turn's outstanding tools have answered", async () => {
    assistant("a", "b");
    await hook(permission);
    reply([result("a")]);
    reply([result("b")], "other-turn");
    reply([result("unrelated")]);
    expect(status()).toBe("NEEDS_PERMISSION");
    reply([result("b")]);
    expect(status()).toBe("RUNNING");
  });

  test("separate tool records survive unrelated notifications and malformed results", async () => {
    assistant("first");
    assistant("second");
    await hook(permission);
    for (let i = 0; i < 18; i++)
      await hook({ hook_event_name: "Notification", notification_type: "auth_success" });
    reply([result("second"), null]);
    reply([
      { type: "tool_result", tool_use_id: {} },
      { type: "text", text: "output" },
    ]);
    expect(status()).toBe("NEEDS_PERMISSION");
    reply([result("first")]);
    expect(status()).toBe("RUNNING");
  });

  test("an idle wait needs a new prompt, not replayed content or a late tool result", async () => {
    await hook(idle);
    reply("original prompt");
    reply([result("old")]);
    reply([null, { type: "text", text: 3 }], "turn-2");
    transcript("user", 1, { message: null });
    transcript("user", 1, { timestamp: "2099" });
    expect(status()).toBe("NEEDS_INPUT");
    reply([{ type: "text", text: "next" }], "turn-2");
    expect(status()).toBe("RUNNING");
  });

  test("a delayed idle hook cannot undo a newer prompt or permission request", async () => {
    await hook(stop);
    reply("continue", "turn-2");
    await hook(idle);
    expect(status()).toBe("RUNNING");
    await hook({ ...permission, prompt_id: "turn-2" });
    await hook(idle);
    expect(status()).toBe("NEEDS_PERMISSION");
    expect(alerts()).toEqual(["session.turn_completed", "session.permission_required"]);
    expect(db.getEventsBySessionId(id, { source: "hook", type: "Notification" })).toHaveLength(1);
  });

  test("a delayed idle callback from an interrupted turn cannot replace a newer prompt", async () => {
    transcript("user", -2, { promptId: "turn-1" });
    transcript("user", -1, { promptId: "turn-2" });
    await hook(idle);
    expect(status()).toBe("RUNNING");
    expect(alerts()).toEqual([]);
    await hook({ ...idle, prompt_id: "turn-2" });
    expect(status()).toBe("NEEDS_INPUT");
    expect(alerts()).toEqual(["session.input_required"]);
  });

  test("duplicate idle callbacks produce only one alert when no Stop fired", async () => {
    await hook(idle);
    await hook(idle);
    expect(alerts()).toEqual(["session.input_required"]);
  });

  test("a permission prompt waits until its result reaches the transcript", async () => {
    assistant("a");
    await hook(permission);
    expect(status()).toBe("NEEDS_PERMISSION");
    transcript("assistant", 1);
    transcript("user", -60);
    transcript("user", 1, { isSidechain: true });
    transcript("user", 1, { isMeta: true });
    transcript("user", 1, { timestamp: "not a date" });
    expect(status()).toBe("NEEDS_PERMISSION");
    reply([result("a")]);
    expect(status()).toBe("RUNNING");
  });

  test("the question itself starts the wait, seconds before Claude's notification", async () => {
    const { notification_type: _, message: __, ...common } = permission;
    const request = { ...common, hook_event_name: "PermissionRequest", tool_name: "Bash" };
    assistant("a");
    await hook(request);
    expect(status()).toBe("NEEDS_PERMISSION");
    reply([result("a")]);
    expect(status()).toBe("RUNNING");
    expect(alerts()).toEqual([]);
    db.updateSession(id, { status: "STOPPED" });
    await hook(request);
    expect(status()).toBe("STOPPED");
  });

  test("an API error ends the wait and raises its own alert", async () => {
    await hook(permission);
    await hook({ hook_event_name: "StopFailure", prompt_id: "turn-1", error: "rate_limit" });
    expect(status()).toBe("RUNNING");
    expect(alerts()).toEqual(["session.permission_required", "session.turn_failed"]);
    expect(db.listSessionNotifications({ sessionId: id })[0]?.body).toContain("rate limit");
  });

  test("a new prompt or a finished turn ends an idle wait", async () => {
    await hook(idle);
    expect(status()).toBe("NEEDS_INPUT");
    transcript("user", 1);
    expect(status()).toBe("RUNNING");
    await hook(idle);
    await hook(stop);
    expect(status()).toBe("RUNNING");
  });

  test("a reply never revives a session that ended", async () => {
    await hook(permission);
    db.updateSession(id, { status: "STOPPED" });
    transcript("user", 1);
    expect(status()).toBe("STOPPED");
  });

  test("a finished turn raises one alert, not a second when Claude goes idle", async () => {
    await hook(stop);
    transcript("user", -60, { promptId: "older-turn" });
    await hook(idle);
    await hook(idle);
    expect(status()).toBe("NEEDS_INPUT");
    expect(alerts()).toEqual(["session.turn_completed"]);
    // The next turn was interrupted: Claude goes idle without sending Stop.
    await hook({ ...idle, prompt_id: "turn-2" });
    expect(alerts()).toEqual(["session.turn_completed", "session.input_required"]);
  });

  test("alerts on idle when an older Claude sends no turn ID", async () => {
    const { prompt_id: _, ...oldStop } = stop;
    const { prompt_id: __, ...oldIdle } = idle;
    await hook(oldStop);
    await hook(oldIdle);
    expect(alerts()).toEqual(["session.turn_completed", "session.input_required"]);
  });

  test("still alerts on idle when alerts for finished turns are off", async () => {
    db.updateDaemonSettings({ notificationEventDefaults: { "session.turn_completed": false } });
    await hook(stop);
    await hook(idle);
    expect(alerts()).toEqual(["session.input_required"]);
  });

  test("events saved by other senders may still use the older field", async () => {
    await hook({ hook_event_name: "Notification", type: "idle_prompt" });
    expect(status()).toBe("NEEDS_INPUT");
  });
});
