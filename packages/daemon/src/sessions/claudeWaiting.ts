import { type EventBus, isRecord, type SessionHandle } from "../../../core";
import { forkSource, resumeTarget } from "../../../core/src/providerSession";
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

export function* recent(
  db: Database,
  sessionId: string,
  source?: "hook" | "transcript",
  before?: number
) {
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

/**
 * `/fork`, `/background` and the tasks of Claude's own list go on without this terminal, but their
 * hooks still name its session. A copy starts without a prompt, a task as an agent. `/branch`
 * moves the terminal and has a prompt.
 */
function startsCopy(session: SessionHandle, payload: unknown): payload is { session_id: string } {
  return (
    isRecord(payload) &&
    (payload.source === "fork"
      ? !payload.prompt_id
      : payload.source === "startup" && Boolean(payload.agent_type)) &&
    typeof payload.session_id === "string" &&
    !forkSource(session) &&
    payload.session_id !== resumeTarget(session)
  );
}

function copiesOf(db: Database, session: SessionHandle) {
  const starts = db.getEventsBySessionId(session.id, { source: "hook", type: "SessionStart" });
  return new Set<unknown>(
    starts.flatMap(({ payload }) => (startsCopy(session, payload) ? payload.session_id : []))
  );
}

/** Whether a hook comes from a copy of the conversation that this terminal does not show. */
export function fromCopy(db: Database, session: SessionHandle, payload: Record<string, unknown>) {
  const { session_id: id } = payload;
  if (!id || id === resumeTarget(session) || payload.source === "resume") return false;
  return startsCopy(session, payload) || copiesOf(db, session).has(id);
}

export function* ownHooks(db: Database, session: SessionHandle, before?: number) {
  const copies = copiesOf(db, session);
  for (const event of recent(db, session.id, "hook", before))
    if (!(isRecord(event.payload) && copies.has(event.payload.session_id))) yield event;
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
    // A subagent can end in a later turn than the one that started it.
    if (hook?.agent_id) continue;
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
    const session = db.getSession(sessionId);
    if (session?.status !== "NEEDS_PERMISSION" && session?.status !== "NEEDS_INPUT") return;
    const { status } = session;
    const answer = reply(payload);
    if (!answer) return;
    for (const asked of ownHooks(db, session, id)) {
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

      const clear = () => {
        if (db.getSession(sessionId)?.status !== status) return;
        db.updateSession(sessionId, { status: "RUNNING" });
        if (sessionManager?.getSession(sessionId))
          sessionManager.updateSessionStatus(sessionId, "RUNNING");
      };
      // The main conversation goes on while a subagent in the background waits for its answer.
      if (status === "NEEDS_PERMISSION" && sessionManager?.getSession(sessionId))
        void sessionManager
          .showsQuestion(sessionId)
          .then((open) => open || clear())
          // The daemon can close its database in between.
          .catch(() => undefined);
      else clear();
      return;
    }
  });
}
