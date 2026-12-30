import * as webpush from "web-push";
import { type EventBus, isRecord, type PushDeliveryResult } from "../../../core";
import type { Database, PushSubscriptionRecord } from "../db/db";

const DEFAULT_PUSH_SUBJECT = "mailto:push@codepiper.dev";
const PUSH_ENABLED_ENV = "CODEPIPER_PUSH_ENABLED";
const PUSH_PUBLIC_KEY_ENV = "CODEPIPER_PUSH_PUBLIC_KEY";
const PUSH_PRIVATE_KEY_ENV = "CODEPIPER_PUSH_PRIVATE_KEY";
const PUSH_SUBJECT_ENV = "CODEPIPER_PUSH_SUBJECT";

type ConsoleLike = Pick<Console, "warn" | "error">;

export interface NotificationCreatedEvent {
  id: number;
  sessionId: string;
  eventType: string;
  title: string;
  body: string | null;
  payload?: Record<string, unknown>;
}

export interface PushRuntimeStatus {
  enabled: boolean;
  configured: boolean;
  reasons: string[];
  publicKey: string | null;
}

interface WebPushClient {
  setVapidDetails(subject: string, publicKey: string, privateKey: string): void;
  sendNotification(
    subscription: {
      endpoint: string;
      expirationTime: number | null;
      keys: { p256dh: string; auth: string };
    },
    payload?: string
  ): Promise<unknown>;
}

type PushNotifierDatabase = Pick<Database, "listPushSubscriptions" | "deletePushSubscription">;

export interface PushNotifierOptions {
  enabled?: boolean;
  vapidPublicKey?: string | null;
  vapidPrivateKey?: string | null;
  vapidSubject?: string | null;
  webPushClient?: WebPushClient;
  logger?: ConsoleLike;
}

const trimmed = (value: string | null | undefined) => value?.trim() ?? "";

const FALLBACK_TEXT: Record<string, string> = {
  "session.turn_completed": "is ready for your next prompt.",
  "session.permission_required": "is waiting for your permission approval.",
  "session.turn_failed": "stopped on an API error.",
  "session.input_required": "is waiting for your input.",
  "session.crashed": "crashed.",
};

const skipped = (reason: NonNullable<PushDeliveryResult["reason"]>): PushDeliveryResult => ({
  attempted: 0,
  delivered: 0,
  expired: 0,
  failed: 0,
  skipped: true,
  reason,
});

function isExpiredSubscriptionError(error: unknown): boolean {
  if (!isRecord(error)) {
    return false;
  }
  const statusCode = error.statusCode;
  return statusCode === 404 || statusCode === 410;
}

function resolveSessionLabel(event: NotificationCreatedEvent): string {
  if (isRecord(event.payload) && typeof event.payload.sessionLabel === "string") {
    const candidate = event.payload.sessionLabel.trim();
    if (candidate.length > 0) {
      return candidate;
    }
  }

  return `session ${event.sessionId.slice(0, 8)}`;
}

function toNotificationPayload(event: NotificationCreatedEvent): string {
  const sessionLabel = resolveSessionLabel(event);
  const includesLabel = (text: string) =>
    text.toLocaleLowerCase().includes(sessionLabel.toLocaleLowerCase());
  const fallback =
    FALLBACK_TEXT[event.eventType] ?? `has an update: ${event.eventType.replaceAll(/[._]+/g, " ")}`;
  const text = event.body?.trim() || `${sessionLabel} ${fallback}`;
  const body = includesLabel(text) ? text : `${sessionLabel}: ${text}`;
  const title = includesLabel(event.title) ? event.title : `${sessionLabel} · ${event.title}`;
  const payload = {
    title,
    body,
    sessionId: event.sessionId,
    sessionLabel,
    notificationId: event.id,
    url: `/sessions/${encodeURIComponent(event.sessionId)}/terminal`,
    tag: `codepiper:notification:${event.id}`,
  };
  return JSON.stringify(payload);
}

export class PushNotifier {
  private readonly db: PushNotifierDatabase;
  private readonly eventBus: EventBus;
  private readonly logger: ConsoleLike;
  private readonly webPushClient: WebPushClient;
  private readonly enabled: boolean;
  private readonly configured: boolean;
  private readonly baseReasons: string[];
  private readonly publicKey: string | null;
  private unsubscribeNotificationCreated: (() => void) | null = null;
  private pendingEvents: NotificationCreatedEvent[] = [];
  private queueProcessing = false;

  constructor(db: PushNotifierDatabase, eventBus: EventBus, options: PushNotifierOptions = {}) {
    this.db = db;
    this.eventBus = eventBus;
    this.logger = options.logger ?? console;
    this.webPushClient = options.webPushClient ?? webpush;
    this.enabled = options.enabled ?? process.env[PUSH_ENABLED_ENV] === "1";
    this.baseReasons = [];
    this.publicKey = null;

    if (!this.enabled) {
      this.baseReasons.push("feature_disabled");
      this.configured = false;
      return;
    }

    const vapidPublicKey = trimmed(options.vapidPublicKey ?? process.env[PUSH_PUBLIC_KEY_ENV]);
    const vapidPrivateKey = trimmed(options.vapidPrivateKey ?? process.env[PUSH_PRIVATE_KEY_ENV]);
    const vapidSubject = trimmed(
      options.vapidSubject ?? process.env[PUSH_SUBJECT_ENV] ?? DEFAULT_PUSH_SUBJECT
    );
    this.publicKey = vapidPublicKey || null;

    if (!vapidPublicKey) {
      this.baseReasons.push("missing_vapid_public_key");
    }
    if (!vapidPrivateKey) {
      this.baseReasons.push("missing_vapid_private_key");
    }
    if (!(vapidPublicKey && vapidPrivateKey)) {
      this.logger.warn(
        `[push] ${PUSH_ENABLED_ENV}=1 but VAPID keys are missing; push delivery disabled`
      );
      this.configured = false;
      return;
    }

    try {
      this.webPushClient.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);
      this.configured = true;
    } catch (error) {
      this.logger.error("[push] Failed to configure VAPID details; push delivery disabled", error);
      this.baseReasons.push("invalid_vapid_configuration");
      this.configured = false;
    }
  }

  getStatus(): PushRuntimeStatus {
    return {
      enabled: this.enabled,
      configured: this.configured,
      reasons: [...this.baseReasons],
      publicKey: this.publicKey,
    };
  }

  start(): void {
    if (!this.configured || this.unsubscribeNotificationCreated) {
      return;
    }

    this.unsubscribeNotificationCreated = this.eventBus.on(
      "notification:created",
      (event: NotificationCreatedEvent) => {
        this.pendingEvents.push(event);
        void this.drainQueue();
      }
    );
  }

  stop(): void {
    if (this.unsubscribeNotificationCreated) {
      this.unsubscribeNotificationCreated();
      this.unsubscribeNotificationCreated = null;
    }
    this.pendingEvents = [];
  }

  async sendTestNotification(params?: {
    title?: string;
    body?: string;
    sessionId?: string;
  }): Promise<PushDeliveryResult> {
    if (!this.configured) return skipped("not_available");

    const subscriptions = this.db.listPushSubscriptions();
    if (subscriptions.length === 0) return skipped("no_subscriptions");

    const event: NotificationCreatedEvent = {
      id: Date.now(),
      sessionId: params?.sessionId?.trim() || "push-test",
      eventType: "session.turn_completed",
      title: params?.title?.trim() || "CodePiper test notification",
      body: params?.body?.trim() || "Push delivery is working.",
    };

    const payload = toNotificationPayload(event);
    return this.deliverPayloadToSubscriptions(payload, subscriptions);
  }

  private async drainQueue(): Promise<void> {
    if (this.queueProcessing) {
      return;
    }

    this.queueProcessing = true;
    try {
      let event = this.pendingEvents.shift();
      while (event) {
        await this.deliverEvent(event);
        event = this.pendingEvents.shift();
      }
    } finally {
      this.queueProcessing = false;
    }
  }

  private async deliverEvent(event: NotificationCreatedEvent): Promise<void> {
    const subscriptions = this.db.listPushSubscriptions();
    if (subscriptions.length === 0) {
      return;
    }

    const payload = toNotificationPayload(event);
    await this.deliverPayloadToSubscriptions(payload, subscriptions);
  }

  private async deliverPayloadToSubscriptions(
    payload: string,
    subscriptions: PushSubscriptionRecord[]
  ): Promise<PushDeliveryResult> {
    const result: PushDeliveryResult = {
      attempted: subscriptions.length,
      delivered: 0,
      expired: 0,
      failed: 0,
      skipped: false,
    };

    await Promise.all(
      subscriptions.map(async (subscription) => {
        try {
          await this.webPushClient.sendNotification(subscription, payload);
          result.delivered += 1;
        } catch (error) {
          if (isExpiredSubscriptionError(error)) {
            this.db.deletePushSubscription(subscription.endpoint);
            result.expired += 1;
            return;
          }

          result.failed += 1;
          const statusCode =
            isRecord(error) && typeof error.statusCode === "number" ? error.statusCode : "unknown";
          this.logger.warn(`[push] Delivery failed for a subscription (status=${statusCode})`);
        }
      })
    );

    return result;
  }
}
