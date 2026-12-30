import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { EventBus } from "@codepiper/core";
import { Database } from "../db/db";
import { SessionManager } from "../sessions/sessionManager";
import { createServer, type DaemonServer } from "./server";

describe("Notification Routes", () => {
  let server: DaemonServer;
  let socketPath: string;
  let tempDir: string;
  let db: Database;
  let eventBus: EventBus;
  let sessionManager: SessionManager;

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "codepiper-notifications-test-"));
    socketPath = path.join(tempDir, "test.sock");

    db = new Database(":memory:");
    await db.init();
    eventBus = new EventBus();
    sessionManager = new SessionManager(db, eventBus);

    server = await createServer(socketPath, sessionManager, db, eventBus, {
      pushNotifierOptions: { enabled: false },
    });
  });

  afterEach(async () => {
    if (sessionManager) await sessionManager.stopAll();
    if (server) await server.stop();
    db.close();
    try {
      if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  });

  function send(method: string, urlPath: string, body?: object) {
    return fetch(`http://localhost${urlPath}`, {
      unix: socketPath,
      method,
      headers: body && { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    } as any);
  }

  function createSession(sessionId: string, provider: "claude-code" | "codex" = "claude-code") {
    db.createSession({ id: sessionId, provider, cwd: "/tmp", status: "RUNNING" });
  }

  function createNotification(
    sessionId: string,
    { eventType = "session.turn_completed", title = "Claude finished" } = {}
  ) {
    return db.insertSessionNotificationWithStatus({
      sessionId,
      provider: "claude-code",
      eventType,
      title,
      payload: { sessionId },
    }).id;
  }

  const subscriptions = "/notifications/push/subscriptions";
  const subscription = {
    endpoint: "https://push.example/endpoint-1",
    expirationTime: 1_800_000_000_000,
    keys: { p256dh: "p256dh-key", auth: "auth-key" },
  };

  test("GET /notifications returns notification list with filters", async () => {
    createSession("session-1", "claude-code");
    createSession("session-2", "codex");

    const id1 = createNotification("session-1", { title: "s1-1" });
    const id2 = createNotification("session-1", {
      title: "s1-2",
      eventType: "session.permission_required",
    });
    const id3 = createNotification("session-2", { title: "s2-1" });
    db.markSessionNotificationRead(id2, "click");

    for (const [query, ids] of [
      ["sessionId=session-1", [id2, id1]],
      ["unreadOnly=true", [id3, id1]],
      [`before=${id3}&limit=2`, [id2, id1]],
    ] as const) {
      const res = await send("GET", `/notifications?${query}`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.notifications.map((n: any) => n.id)).toEqual(ids);
    }
  });

  test("GET /notifications/counts returns unread totals", async () => {
    createSession("session-1");
    createSession("session-2");

    const readId = createNotification("session-1");
    createNotification("session-1");
    createNotification("session-2");
    db.markSessionNotificationRead(readId, "click");

    const res = await send("GET", "/notifications/counts");
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.counts.totalUnread).toBe(2);
    expect(data.counts.bySession).toEqual({ "session-1": 1, "session-2": 1 });
  });

  test("GET /notifications/push/status returns daemon push runtime status", async () => {
    const expectDisabled = async () => {
      const res = await send("GET", "/notifications/push/status");
      expect(res.status).toBe(200);
      const { status } = await res.json();
      expect(status.enabled).toBe(false);
      expect(status.configured).toBe(false);
      expect(status.publicKey).toBeNull();
      expect(status.reasons).toEqual(expect.arrayContaining(["feature_disabled"]));
    };
    await expectDisabled();
    db.updateDaemonSettings({
      notificationsEnabled: true,
      systemNotificationsEnabled: true,
    });
    await expectDisabled();
  });

  test("POST /notifications/push/test returns skipped result when push runtime is unavailable", async () => {
    const response = await send("POST", "/notifications/push/test", {});
    expect(response.status).toBe(200);
    expect((await response.json()).result).toEqual({
      attempted: 0,
      delivered: 0,
      expired: 0,
      failed: 0,
      skipped: true,
      reason: "not_available",
    });
  });

  test("POST /notifications/:id/read marks one notification idempotently", async () => {
    createSession("session-1");
    const notificationId = createNotification("session-1");

    const readEvents: Array<Record<string, unknown>> = [];
    const countEvents: Array<Record<string, unknown>> = [];
    const unsubscribeRead = eventBus.on("notification:read", (event) => {
      readEvents.push(event as Record<string, unknown>);
    });
    const unsubscribeCounts = eventBus.on("notification:counts_updated", (event) => {
      countEvents.push(event as Record<string, unknown>);
    });

    const path = `/notifications/${notificationId}/read`;
    const first = await send("POST", path, { readSource: "click" });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ success: true, changed: true });

    const second = await send("POST", path, { readSource: "bulk" });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ success: true, changed: false });

    expect(readEvents).toHaveLength(1);
    expect(readEvents[0].id).toBe(notificationId);
    expect(readEvents[0].readSource).toBe("click");

    expect(countEvents).toHaveLength(1);
    expect(countEvents[0].totalUnread).toBe(0);

    unsubscribeRead();
    unsubscribeCounts();
  });

  test("POST /notifications/read marks notifications in bulk", async () => {
    createSession("session-1");
    createSession("session-2");
    createNotification("session-1");
    createNotification("session-1");
    createNotification("session-2");

    const scopedRes = await send("POST", "/notifications/read", {
      sessionId: "session-1",
      readSource: "open_session",
    });
    expect(scopedRes.status).toBe(200);
    expect((await scopedRes.json()).updated).toBe(2);

    const countsRes = await send("GET", "/notifications/counts");
    expect(countsRes.status).toBe(200);
    const countsData = await countsRes.json();
    expect(countsData.counts.totalUnread).toBe(1);
    expect(countsData.counts.bySession).toEqual({ "session-2": 1 });
  });

  test("session notification prefs endpoints read and update prefs", async () => {
    createSession("session-1");
    const prefs = "/sessions/session-1/notifications/prefs";

    const getDefault = await send("GET", prefs);
    expect(getDefault.status).toBe(200);
    const defaultData = await getDefault.json();
    expect(defaultData.prefs.sessionId).toBe("session-1");
    expect(defaultData.prefs.enabled).toBeNull();

    const putRes = await send("PUT", prefs, { enabled: false });
    expect(putRes.status).toBe(200);
    expect((await putRes.json()).prefs.enabled).toBe(false);

    const getUpdated = await send("GET", prefs);
    expect(getUpdated.status).toBe(200);
    expect((await getUpdated.json()).prefs.enabled).toBe(false);
  });

  test("push subscription endpoints upsert, list, and delete subscriptions", async () => {
    const initialList = await send("GET", subscriptions);
    expect(initialList.status).toBe(200);
    expect((await initialList.json()).subscriptions).toEqual([]);

    const putFirst = await send("PUT", subscriptions, subscription);
    expect(putFirst.status).toBe(200);
    const putFirstData = await putFirst.json();
    expect(putFirstData.subscription.endpoint).toBe("https://push.example/endpoint-1");
    expect(putFirstData.subscription.expirationTime).toBe(1_800_000_000_000);

    const putUpdate = await send("PUT", subscriptions, { ...subscription, expirationTime: null });
    expect(putUpdate.status).toBe(200);
    expect((await putUpdate.json()).subscription.expirationTime).toBeNull();

    const listAfterUpsert = await send("GET", subscriptions);
    expect(listAfterUpsert.status).toBe(200);
    const listAfterUpsertData = await listAfterUpsert.json();
    expect(listAfterUpsertData.subscriptions).toHaveLength(1);
    expect(listAfterUpsertData.subscriptions[0].endpoint).toBe("https://push.example/endpoint-1");
    expect(listAfterUpsertData.subscriptions[0].expirationTime).toBeNull();

    for (const deleted of [true, false]) {
      const res = await send("DELETE", subscriptions, { endpoint: subscription.endpoint });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ success: true, deleted });
    }
  });

  test("push subscription endpoint validation enforces https with localhost http exception", async () => {
    const put = (endpoint: string) => send("PUT", subscriptions, { ...subscription, endpoint });
    expect((await put("http://push.example/insecure")).status).toBe(400);

    const localhostHttp = await put("http://localhost:8787/dev-push");
    expect(localhostHttp.status).toBe(200);
    const localhostData = await localhostHttp.json();
    expect(localhostData.subscription.endpoint).toBe("http://localhost:8787/dev-push");

    expect((await put("https://user:pass@push.example/endpoint")).status).toBe(400);
  });

  test("returns validation errors for invalid notification queries and payloads", async () => {
    createSession("session-1");
    createNotification("session-1");

    const { keys } = subscription;
    const tooLong = "x".repeat(65);
    for (const [status, method, path, body] of [
      [400, "GET", "/notifications?unreadOnly=1"],
      [400, "GET", "/notifications?before=0"],
      [400, "GET", "/notifications?limit=500"],
      [404, "GET", "/notifications?sessionId=missing-session"],
      [400, "POST", "/notifications/1/read", { readSource: "" }],
      [400, "POST", "/notifications/1/read", { readSource: tooLong }],
      [400, "POST", "/notifications/read", { sessionId: "" }],
      [400, "POST", "/notifications/read", { readSource: tooLong }],
      [404, "GET", "/sessions/missing/notifications/prefs"],
      [400, "PUT", "/sessions/session-1/notifications/prefs", { enabled: "yes" }],
      [
        400,
        "PUT",
        subscriptions,
        { endpoint: "https://push.example/endpoint-2", keys: { ...keys, p256dh: "" } },
      ],
      [400, "PUT", subscriptions, { endpoint: "not-a-valid-url", keys }],
      [400, "DELETE", subscriptions, { endpoint: "" }],
      [400, "POST", "/notifications/push/test", { title: 42 }],
    ] as const) {
      const response = await send(method, path, body);
      expect(response.status, `${method} ${path}`).toBe(status);
    }
  });
});
