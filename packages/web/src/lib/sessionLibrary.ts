import type { Session } from "../types/api";

function isSessionRecord(value: unknown): value is Session {
  if (!(value && typeof value === "object")) return false;
  const candidate = value as Partial<Session>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.provider === "string" &&
    typeof candidate.cwd === "string" &&
    typeof candidate.status === "string" &&
    typeof candidate.createdAt === "string" &&
    typeof candidate.updatedAt === "string"
  );
}

export function applySessionMessage(sessions: Session[], value: unknown): Session[] {
  if (!(value && typeof value === "object")) return sessions;
  const { type, sessionId, session, tags, kept } = value as Record<string, unknown>;
  if (type === "session_deleted" && typeof sessionId === "string") {
    return sessions.filter((item) => item.id !== sessionId);
  }
  if (
    type === "session_keep_updated" &&
    typeof sessionId === "string" &&
    typeof kept === "boolean"
  ) {
    return sessions.map((item) =>
      item.id === sessionId && !!item.kept !== kept ? { ...item, kept } : item
    );
  }
  if (type === "session_tags_updated" && typeof sessionId === "string") {
    if (!(Array.isArray(tags) && tags.every((tag) => typeof tag === "string"))) return sessions;
    return sessions.map((item) => (item.id === sessionId ? { ...item, tags } : item));
  }
  if ((type === "session_created" || type === "session_updated") && isSessionRecord(session)) {
    if (type === "session_created" && !sessions.some((item) => item.id === session.id)) {
      return [...sessions, session];
    }
    // A resume snapshot may predate a separate tag or retention edit.
    return sessions.map((item) =>
      item.id === session.id ? { ...session, tags: item.tags ?? [], kept: item.kept } : item
    );
  }
  return sessions;
}
