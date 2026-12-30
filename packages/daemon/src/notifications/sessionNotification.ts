import type { EventBus } from "../../../core";
import type { Database } from "../db/db";

interface SessionNotification {
  eventType: string;
  title: string;
  body: string;
  payload: Record<string, unknown>;
  sourceEventId?: number;
}

/** Save an alert and announce it, unless the person turned it off. */
export function notifySession(
  { db, eventBus }: { db: Database; eventBus: EventBus },
  session: { id: string; provider: string },
  { sourceEventId, ...alert }: SessionNotification
) {
  const settings = db.getDaemonSettings();
  if (!settings.notificationsEnabled) return;
  if (db.getSessionNotificationPrefs(session.id).enabled === false) return;
  if (settings.notificationEventDefaults[alert.eventType] === false) return;

  const saved = { sessionId: session.id, provider: session.provider, ...alert };
  const { id, inserted } = db.insertSessionNotificationWithStatus({ ...saved, sourceEventId });
  if (!inserted) return;
  eventBus.emit("notification:created", {
    id,
    ...saved,
    sourceEventId: sourceEventId ?? null,
    createdAt: new Date(),
    readAt: null,
    readSource: null,
  });
  eventBus.emit("notification:counts_updated", db.getSessionNotificationCounts());
}
