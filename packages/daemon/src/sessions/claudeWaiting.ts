import type { EventBus } from "../../../core";
import type { Database } from "../db/db";
import type { SessionManager } from "./sessionManager";

type ClaudePrompt = "permission_prompt" | "idle_prompt";

/** Which prompt a Notification reports. Claude names the field notification_type. */
export function claudePrompt(payload: unknown): ClaudePrompt | undefined {
  const data = payload as { notification_type?: unknown; type?: unknown } | null;
  const value = data?.notification_type ?? data?.type;
  return value === "permission_prompt" || value === "idle_prompt" ? value : undefined;
}

/** Claude reports an idle prompt about a minute after the Stop that already raised an alert. */
export function turnAlreadyAlerted(db: Database, sessionId: string, promptId: unknown): boolean {
  // Without an ID the turns cannot be matched. Two alerts are better than none.
  if (typeof promptId !== "string") return false;
  const [stop] = db.getEventsBySessionId(sessionId, { type: "Stop", order: "desc", limit: 1 });
  if (!stop || (stop.payload as { prompt_id?: unknown }).prompt_id !== promptId) return false;
  return Boolean(
    db.db
      .query(
        "SELECT 1 FROM session_notifications WHERE source_event_id = ? AND event_type = 'session.turn_completed'"
      )
      .get(stop.id)
  );
}

/**
 * Claude has no hook for "the person answered". The answer shows up in the transcript, as a new
 * prompt or a tool result written after the notification.
 */
export function clearWaitingOnReply({
  db,
  eventBus,
  sessionManager,
}: {
  db: Database;
  eventBus: EventBus;
  sessionManager?: SessionManager;
}): () => void {
  return eventBus.on("session:event", ({ sessionId, source, type, payload }) => {
    if (source !== "transcript" || type !== "user") return;
    if (payload.isMeta || payload.isSidechain) return;
    const status = db.getSession(sessionId)?.status;
    if (status !== "NEEDS_PERMISSION" && status !== "NEEDS_INPUT") return;

    const [asked] = db
      .getEventsBySessionId(sessionId, { type: "Notification", order: "desc", limit: 10 })
      .filter((event) => claudePrompt(event.payload));
    if (!(asked && Date.parse(payload.timestamp) > asked.timestamp.getTime())) return;

    db.updateSession(sessionId, { status: "RUNNING" });
    if (sessionManager?.getSession(sessionId)) {
      sessionManager.updateSessionStatus(sessionId, "RUNNING");
    }
  });
}
