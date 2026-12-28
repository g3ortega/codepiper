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

  async function hook(data: { hook_event_name: string }) {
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
    const payload = { type, timestamp, isSidechain: false, ...fields };
    const record = { sessionId: id, source: "transcript" as const, type, payload };
    eventBus.emit("session:event", { id: db.insertEvent(record), ...record });
  }

  test("a permission prompt waits until its result reaches the transcript", async () => {
    await hook(permission);
    expect(status()).toBe("NEEDS_PERMISSION");
    transcript("assistant", 1);
    transcript("user", -60);
    transcript("user", 1, { isSidechain: true });
    transcript("user", 1, { isMeta: true });
    transcript("user", 1, { timestamp: "not a date" });
    expect(status()).toBe("NEEDS_PERMISSION");
    transcript("user", 1);
    expect(status()).toBe("RUNNING");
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
    await hook(idle);
    expect(status()).toBe("NEEDS_INPUT");
    expect(alerts()).toEqual(["session.turn_completed"]);
    // The next turn was interrupted: Claude goes idle without sending Stop.
    await hook({ ...idle, prompt_id: "turn-2" } as typeof idle);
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
    await hook({ hook_event_name: "Notification", type: "idle_prompt" } as object as typeof idle);
    expect(status()).toBe("NEEDS_INPUT");
  });
});
