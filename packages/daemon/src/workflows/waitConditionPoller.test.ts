import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getEventListeners } from "node:events";
import { Database } from "../db/db.ts";
import { WaitConditionPoller } from "./waitConditionPoller.ts";
import type { WaitCondition } from "./workflowTypes.ts";

describe("WaitConditionPoller", () => {
  let db: Database;
  let poller: WaitConditionPoller;
  let sessionId: string;

  beforeEach(async () => {
    db = new Database(":memory:");
    await db.init();
    poller = new WaitConditionPoller(db, 50); // 50ms poll interval for faster tests
    sessionId = "test-session-123";

    db.createSession({
      id: sessionId,
      provider: "claude-code",
      cwd: "/test",
      status: "RUNNING",
    });
  });

  afterEach(() => {
    db.close();
  });

  describe("cancellation", () => {
    test("does not query for an already aborted wait", async () => {
      const controller = new AbortController();
      controller.abort();
      db.getEventsBySessionId = () => {
        throw new Error("Unexpected event query");
      };

      await expect(
        poller.wait(sessionId, [{ type: "stop" }], controller.signal)
      ).rejects.toMatchObject({
        name: "AbortError",
      });
      expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    });

    test("interrupts an indefinite wait during the poll delay and removes its listener", async () => {
      const controller = new AbortController();
      const { signal } = controller;
      const slowPoller = new WaitConditionPoller(db, 60_000);
      const pending = slowPoller.wait(sessionId, [{ type: "stop" }], signal);
      expect(getEventListeners(signal, "abort")).toHaveLength(1);
      controller.abort();
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      expect(getEventListeners(signal, "abort")).toHaveLength(0);
    }, 1000);

    test("does not retain listeners after polling succeeds or times out", async () => {
      const { signal } = new AbortController();
      const fastPoller = new WaitConditionPoller(db, 5);
      const pending = fastPoller.wait(sessionId, [{ type: "stop" }], signal);
      db.insertEvent({ sessionId, source: "hook", type: "Stop", payload: {} });
      await pending;
      expect(getEventListeners(signal, "abort")).toHaveLength(0);

      await expect(
        fastPoller.wait(sessionId, [{ type: "timeout", timeout: 15 }], signal)
      ).rejects.toThrow(/timeout/i);
      expect(getEventListeners(signal, "abort")).toHaveLength(0);
    });
  });

  test("ends at once when Claude reports an API error or the terminal is gone", async () => {
    const wait = () => poller.wait(sessionId, [{ type: "stop" }]);
    db.updateSession(sessionId, { status: "CRASHED" });
    await expect(wait()).rejects.toThrow("session ended");
    db.updateSession(sessionId, { status: "RUNNING" });
    db.insertEvent({
      sessionId,
      source: "hook",
      type: "StopFailure",
      payload: { error: "rate_limit" },
    });
    await expect(wait()).rejects.toThrow("rate_limit");
  });

  test("finds an idle prompt after many permission prompts", async () => {
    for (const notification_type of [...Array(12).fill("permission_prompt"), "idle_prompt"]) {
      db.insertEvent({
        sessionId,
        source: "hook",
        type: "Notification",
        payload: { notification_type },
      });
    }
    await poller.wait(sessionId, [{ type: "idle_prompt", timeout: 200 }]);
  });

  test("should handle empty conditions array", async () => {
    await expect(poller.wait(sessionId, [])).rejects.toThrow();
  });

  test("should resolve immediately if condition already met", async () => {
    // Insert event before waiting
    db.insertEvent({
      sessionId,
      source: "hook",
      type: "Stop",
      payload: {},
    });

    const condition: WaitCondition = { type: "stop" };
    await poller.wait(sessionId, [condition]);
  });

  const event = (type: string, payload: object = {}) =>
    db.insertEvent({ sessionId, source: "hook", type, payload });

  test.each<[title: string, conditions: WaitCondition[], type: string, payload: object]>([
    [
      "an idle_prompt notification",
      [{ type: "idle_prompt" }],
      "Notification",
      { notification_type: "idle_prompt" },
    ],
    [
      "a permission_prompt notification",
      [{ type: "permission_prompt" }],
      "Notification",
      { notification_type: "permission_prompt" },
    ],
    [
      "a custom event",
      [{ type: "event", eventType: "CustomEvent" }],
      "CustomEvent",
      { data: "test" },
    ],
    ["the second of two conditions", [{ type: "idle_prompt" }, { type: "stop" }], "Stop", {}],
  ])("should resolve on %s", async (_title, conditions, type, payload) => {
    const pending = poller.wait(sessionId, conditions);
    event(type, payload);
    await pending;
  });

  test("ends soon after an event that comes during a wait without a limit", async () => {
    let arrived = Number.NaN;
    setTimeout(() => {
      event("Stop");
      arrived = performance.now();
    }, 280);
    await poller.wait(sessionId, [{ type: "idle_prompt" }, { type: "stop" }]);
    expect(performance.now() - arrived).toBeLessThan(200);
  });

  test.each<{ title: string; conditions: WaitCondition[]; id?: string; notification?: string }>([
    { title: "idle_prompt never arrives", conditions: [{ type: "idle_prompt", timeout: 20 }] },
    {
      title: "only another notification arrives",
      conditions: [{ type: "idle_prompt", timeout: 20 }],
      notification: "auth_success",
    },
    {
      title: "permission_prompt never arrives",
      conditions: [{ type: "permission_prompt", timeout: 20 }],
    },
    { title: "Stop never arrives", conditions: [{ type: "stop", timeout: 20 }] },
    {
      title: "a custom event never arrives",
      conditions: [{ type: "event", eventType: "CustomEvent", timeout: 20 }],
    },
    {
      title: "the shorter of two limits is over",
      conditions: [
        { type: "idle_prompt", timeout: 1000 },
        { type: "stop", timeout: 20 },
      ],
    },
    {
      title: "the session does not exist",
      conditions: [{ type: "stop", timeout: 20 }],
      id: "non-existent",
    },
  ])("should time out when $title", async ({ conditions, id = sessionId, notification }) => {
    if (notification) event("Notification", { notification_type: notification });
    await expect(new WaitConditionPoller(db, 5).wait(id, conditions)).rejects.toThrow(/timeout/i);
  });
});
