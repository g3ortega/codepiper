import { describe, expect, test } from "bun:test";
import { EventBus } from "@codepiper/core";
import { Database } from "../db/db";
import {
  type NotificationCreatedEvent,
  PushNotifier,
  type PushNotifierOptions,
} from "./pushNotifier";

function createSubscription(endpoint: string) {
  const now = new Date();
  return {
    endpoint,
    keys: { p256dh: `${endpoint}-p256dh`, auth: `${endpoint}-auth` },
    expirationTime: null,
    createdAt: now,
    updatedAt: now,
  };
}

/** Starts a notifier that has VAPID keys and records what it delivers. */
function start({
  endpoints = ["https://push.example/endpoint-1"],
  deletePushSubscription = () => false,
  ...options
}: PushNotifierOptions & {
  endpoints?: string[];
  deletePushSubscription?: (endpoint: string) => boolean;
} = {}) {
  const eventBus = new EventBus<Record<string, unknown>>();
  const delivered: Array<{ endpoint: string; payload: string }> = [];
  const db = {
    listPushSubscriptions: () => endpoints.map(createSubscription),
    deletePushSubscription,
  };
  const notifier = new PushNotifier(db as any, eventBus, {
    enabled: true,
    vapidPublicKey: "vapid-public",
    vapidPrivateKey: "vapid-private",
    webPushClient: {
      setVapidDetails: () => {},
      sendNotification: async ({ endpoint }, payload = "") => {
        delivered.push({ endpoint, payload });
      },
    },
    ...options,
  });
  notifier.start();
  return { eventBus, delivered };
}

async function notify(eventBus: EventBus, change: Partial<NotificationCreatedEvent> = {}) {
  eventBus.emit("notification:created", {
    id: 1,
    sessionId: "session-1",
    eventType: "session.turn_completed",
    title: "Claude finished a turn",
    body: null,
    payload: { sessionLabel: "operator" },
    ...change,
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("PushNotifier", () => {
  test("does not deliver when disabled", async () => {
    const { eventBus, delivered } = start({ enabled: false });
    await notify(eventBus);
    expect(delivered).toEqual([]);
  });

  test("warns and disables delivery when enabled but VAPID keys are missing", async () => {
    const warnings: string[] = [];
    const { eventBus, delivered } = start({
      vapidPublicKey: "",
      vapidPrivateKey: "",
      logger: { warn: (message: string) => warnings.push(message), error: () => {} },
    });
    await notify(eventBus);
    expect(delivered).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("VAPID keys are missing");
  });

  test("delivers payload to all stored subscriptions when enabled", async () => {
    const { eventBus, delivered } = start({
      endpoints: ["https://push.example/endpoint-1", "https://push.example/endpoint-2"],
      vapidSubject: "mailto:test@example.com",
    });
    await notify(eventBus, { id: 42, sessionId: "session-42", title: "Turn complete" });

    expect(delivered).toHaveLength(2);
    expect(delivered[0].endpoint).toContain("endpoint-1");
    expect(delivered[1].endpoint).toContain("endpoint-2");

    const payload = JSON.parse(delivered[0].payload);
    expect(payload.notificationId).toBe(42);
    expect(payload.sessionId).toBe("session-42");
    expect(payload.url).toBe("/sessions/session-42/terminal");
    expect(payload.tag).toBe("codepiper:notification:42");
  });

  test("uses permission-required fallback body when notification body is missing", async () => {
    const { eventBus, delivered } = start();
    await notify(eventBus, {
      id: 77,
      eventType: "session.permission_required",
      title: "Permission required",
    });

    expect(delivered).toHaveLength(1);
    const payload = JSON.parse(delivered[0].payload);
    expect(payload.body).toBe("operator is waiting for your permission approval.");
    expect(payload.notificationId).toBe(77);
  });

  test("deletes expired subscriptions when push endpoint returns 410", async () => {
    const deletedEndpoints: string[] = [];
    const { eventBus } = start({
      endpoints: ["https://push.example/expired-endpoint", "https://push.example/active-endpoint"],
      webPushClient: {
        setVapidDetails: () => {},
        sendNotification: async ({ endpoint }) => {
          if (endpoint.includes("expired")) throw { statusCode: 410 };
        },
      },
      deletePushSubscription: (endpoint) => {
        deletedEndpoints.push(endpoint);
        return true;
      },
    });
    await notify(eventBus);
    expect(deletedEndpoints).toEqual(["https://push.example/expired-endpoint"]);
  });

  test("does not gate delivery on daemon notification settings at runtime", async () => {
    const eventBus = new EventBus<Record<string, unknown>>();
    const payloads: string[] = [];
    const db = new Database(":memory:");
    await db.init();
    db.upsertPushSubscription({
      endpoint: "https://push.example/runtime-endpoint",
      expirationTime: null,
      keys: { p256dh: "runtime-p256dh", auth: "runtime-auth" },
    });
    const notifier = new PushNotifier(db, eventBus, {
      enabled: true,
      vapidPublicKey: "vapid-public",
      vapidPrivateKey: "vapid-private",
      webPushClient: {
        setVapidDetails: () => {},
        sendNotification: async (_subscription, payload = "") => void payloads.push(payload),
      },
    });
    notifier.start();

    await notify(eventBus, { id: 1 });
    expect(payloads).toHaveLength(1);

    db.updateDaemonSettings({ notificationsEnabled: true, systemNotificationsEnabled: false });
    await notify(eventBus, { id: 2 });
    expect(payloads).toHaveLength(2);

    db.updateDaemonSettings({ systemNotificationsEnabled: true });
    await notify(eventBus, { id: 3 });
    expect(payloads).toHaveLength(3);

    const payload = JSON.parse(payloads[2]);
    expect(payload.notificationId).toBe(3);
    expect(payload.sessionId).toBe("session-1");

    notifier.stop();
    db.close();
  });
});
