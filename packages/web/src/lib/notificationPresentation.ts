import { isRecord } from "@codepiper/core/src/isRecord";
import type { SessionNotificationRecord } from "@/types/api";
import { getProviderInfo } from "./providerCapabilities";

const EVENT_LABELS: Record<string, string> = {
  "session.turn_completed": "Turn completed",
  "session.turn_failed": "Turn failed",
  "session.permission_required": "Permission required",
  "session.input_required": "Input required",
  "session.crashed": "Session crashed",
};

function parseIsoDate(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number" && !(value instanceof Date))
    return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function parseNotificationRecord(value: unknown): SessionNotificationRecord | null {
  if (!isRecord(value)) {
    return null;
  }
  if (typeof value.id !== "number" || typeof value.sessionId !== "string") {
    return null;
  }
  if (typeof value.title !== "string" || typeof value.eventType !== "string") {
    return null;
  }
  const createdAt = parseIsoDate(value.createdAt);
  if (!createdAt) {
    return null;
  }

  return {
    id: value.id,
    sessionId: value.sessionId,
    provider: typeof value.provider === "string" ? value.provider : "unknown",
    eventType: value.eventType,
    sourceEventId: typeof value.sourceEventId === "number" ? value.sourceEventId : null,
    title: value.title,
    body: typeof value.body === "string" ? value.body : null,
    payload: isRecord(value.payload) ? value.payload : {},
    createdAt,
    readAt: parseIsoDate(value.readAt),
    readSource: typeof value.readSource === "string" ? value.readSource : null,
  };
}

function getNotificationEventLabel(eventType: string): string {
  if (Object.hasOwn(EVENT_LABELS, eventType)) {
    return EVENT_LABELS[eventType];
  }
  const text = eventType.replace(/[._]+/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function getNotificationSessionLabel(
  notification: SessionNotificationRecord,
  resolvedSessionLabel?: string | null
): string {
  if (typeof resolvedSessionLabel === "string" && resolvedSessionLabel.trim()) {
    return resolvedSessionLabel.trim();
  }

  const payload = notification.payload;
  if (
    isRecord(payload) &&
    typeof payload.sessionLabel === "string" &&
    payload.sessionLabel.trim()
  ) {
    return payload.sessionLabel.trim();
  }
  return `#${notification.sessionId.slice(0, 8)}`;
}

export function getNotificationTitle(
  notification: SessionNotificationRecord,
  resolvedSessionLabel?: string | null
): string {
  const sessionLabel = getNotificationSessionLabel(notification, resolvedSessionLabel);
  const normalizedTitle =
    notification.title.trim() || getNotificationEventLabel(notification.eventType);
  if (
    normalizedTitle === sessionLabel ||
    normalizedTitle.startsWith(`${sessionLabel} · `) ||
    normalizedTitle.startsWith(`${sessionLabel}: `)
  ) {
    return normalizedTitle;
  }
  return `${sessionLabel} · ${normalizedTitle}`;
}

export function getNotificationTargetPath(sessionId: string): string {
  return `/sessions/${encodeURIComponent(sessionId)}/terminal`;
}

export function getNotificationDetail(notification: SessionNotificationRecord) {
  const { eventType, payload, body } = notification;
  switch (eventType) {
    case "session.turn_completed":
    case "session.permission_required":
    case "session.input_required":
      return null;
    case "session.crashed":
      if (typeof payload?.exitCode === "number") return `Exit code ${payload.exitCode}`;
      break;
    case "session.turn_failed":
      if (typeof payload?.error === "string" && payload.error.trim()) {
        return `API error · ${payload.error.replaceAll("_", " ")}`;
      }
      break;
  }
  return body?.trim() || null;
}

export function getSystemNotificationBody(notification: SessionNotificationRecord) {
  const { label } = getProviderInfo(notification.provider);
  const detail = getNotificationDetail(notification);
  return detail ? `${label} · ${detail}` : label;
}
