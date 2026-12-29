import { type EventBus, isRecord } from "../../../core";
import { isModelId } from "../../../core/src/launchModel";
import type { Database, EventRecord } from "../db/db";
import type { SessionManager } from "./sessionManager";
import { transcriptTime } from "./transcriptUsage";

type ClaudePrompt = "permission_prompt" | "idle_prompt";

/** Which prompt a Notification reports. Claude names the field notification_type. */
export function claudePrompt(payload: unknown): ClaudePrompt | undefined {
  const data = payload as { notification_type?: unknown; type?: unknown } | null;
  const value = data?.notification_type ?? data?.type;
  return value === "permission_prompt" || value === "idle_prompt" ? value : undefined;
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function* recent(db: Database, sessionId: string, source?: "hook" | "transcript", before?: number) {
  for (;;) {
    const rows = db.getEventsBySessionId(sessionId, {
      ...(source && { source }),
      order: "desc",
      limit: 16,
      ...(before && { before }),
    });
    yield* rows;
    if (rows.length < 16) return;
    before = rows.at(-1)?.id;
  }
}

/** The model and effort that Claude Code reported last, since it started in this terminal. */
export function claudeReport(db: Database, sessionId: string) {
  let report: { model?: string; effort?: string; at: string } | undefined;
  for (const { payload, timestamp } of recent(db, sessionId, "hook")) {
    if (!isRecord(payload) || payload.agent_id) continue;
    const { model, effort, source } = payload;
    const level = isRecord(effort) ? effort.level : undefined;
    const at = report?.at ?? timestamp.toISOString();
    if (!report?.model && isModelId(model)) report = { ...report, model, at };
    if (!report?.effort && nonempty(level)) report = { ...report, effort: level, at };
    if ((report?.model && report.effort) || source === "startup" || source === "resume") break;
  }
  return report;
}

function reply(payload: unknown) {
  if (
    !isRecord(payload) ||
    payload.isMeta ||
    payload.isSidechain ||
    !isRecord(payload.message) ||
    payload.message.role !== "user"
  )
    return;
  const time = transcriptTime(payload.timestamp);
  if (!time) return;
  const { content } = payload.message;
  const blocks = Array.isArray(content) ? content.filter(isRecord) : [];
  const results = blocks.filter((block) => block.type === "tool_result");
  const ids = results.map((block) => block.tool_use_id).filter(nonempty);
  if (results.length && !ids.length) return;
  const text =
    nonempty(content) || blocks.some((block) => block.type === "text" && nonempty(block.text));
  if (!(ids.length || text)) return;
  return { time, ids, promptId: payload.promptId };
}

// Stop and idle may both announce a single turn. A different ID alone does not
// prove staleness: an interrupted turn can go idle without ever sending Stop.
export function idleDisposition(db: Database, sessionId: string, promptId: unknown) {
  if (!nonempty(promptId)) return "notify";
  let laterPrompt = 0;
  for (const event of recent(db, sessionId)) {
    const input =
      event.source === "transcript" && event.type === "user" ? reply(event.payload) : undefined;
    const hook = event.source === "hook" && isRecord(event.payload) ? event.payload : undefined;
    const turn = hook?.prompt_id ?? (input && !input.ids.length ? input.promptId : undefined);
    if (!nonempty(turn)) continue;
    if (turn === promptId) {
      if (laterPrompt > (input?.time ?? event.timestamp).getTime()) return "stale";
      break;
    }
    // Hooks arrive in order but the tailer can replay old transcript lines.
    laterPrompt = Math.max(laterPrompt, input?.time.getTime() ?? Infinity);
  }
  const alert = db.db
    .query(`SELECT 1 FROM session_notifications AS n
    JOIN events AS e ON n.source_event_id=e.id
    WHERE n.session_id=? AND n.event_type IN ('session.turn_completed','session.input_required')
      AND CASE WHEN json_valid(e.payload_json) THEN json_extract(e.payload_json,'$.prompt_id') END = ?
    LIMIT 1`)
    .get(sessionId, promptId);
  return alert ? "alerted" : "notify";
}

// PermissionRequest has no tool_use_id. A sibling tool can finish while the
// approval menu stays open, so account for all calls in the current turn.
function toolsAnswered(db: Database, asked: EventRecord, before: number, ids: string[]) {
  const promptId = isRecord(asked.payload) && asked.payload.prompt_id;
  const answered = new Set(ids);
  let matched = false;
  for (const event of recent(db, asked.sessionId, "transcript", before)) {
    const data = event.payload;
    if (event.type === "user") {
      const prior = reply(data);
      if (!prior) continue;
      if (!prior.ids.length) {
        if (event.id < asked.id) break;
        continue;
      }
      if (nonempty(promptId) && nonempty(prior.promptId) && prior.promptId !== promptId) continue;
      for (const id of prior.ids) answered.add(id);
    }
    if (
      event.type !== "assistant" ||
      !isRecord(data) ||
      data.isSidechain ||
      data.isMeta ||
      !isRecord(data.message) ||
      !Array.isArray(data.message.content)
    )
      continue;
    for (const block of data.message.content) {
      if (block?.type !== "tool_use" || !nonempty(block.id)) continue;
      if (!answered.has(block.id)) return false;
      if (ids.includes(block.id)) matched = true;
    }
  }
  return matched;
}

function startsWait({ type, payload }: EventRecord) {
  if (!isRecord(payload)) return false;
  if (type === "Notification") return claudePrompt(payload) !== undefined;
  return (
    type === "PermissionRequest" &&
    isRecord(payload.decision) &&
    payload.decision.decision === "ask"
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
  return eventBus.on("session:event", ({ id, sessionId, source, type, payload }) => {
    if (source !== "transcript" || type !== "user") return;
    const status = db.getSession(sessionId)?.status;
    if (status !== "NEEDS_PERMISSION" && status !== "NEEDS_INPUT") return;
    const answer = reply(payload);
    if (!answer) return;
    for (const asked of recent(db, sessionId, "hook", id)) {
      if (!startsWait(asked)) continue;
      if (answer.time <= asked.timestamp) return;
      const turn = isRecord(asked.payload) ? asked.payload.prompt_id : undefined;
      if (answer.ids.length) {
        if (
          status !== "NEEDS_PERMISSION" ||
          (nonempty(turn) && nonempty(answer.promptId) && turn !== answer.promptId)
        )
          return;
        if (!toolsAnswered(db, asked, id, answer.ids)) return;
      } else if (nonempty(turn) && answer.promptId === turn) return;

      db.updateSession(sessionId, { status: "RUNNING" });
      if (sessionManager?.getSession(sessionId)) {
        sessionManager.updateSessionStatus(sessionId, "RUNNING");
      }
      return;
    }
  });
}
