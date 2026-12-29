import { isRecord, type ObservedModel, type SessionHandle } from "../../../core";
import { isModelId } from "../../../core/src/launchModel";
import type { Database, EventRecord } from "../db/db";
import { claudePrompt, ownHooks, recent } from "./claudeWaiting";

export interface ClaudeTurn {
  state: "working" | "ready" | "failed";
  since: Date;
  /** The prompt that runs, or that ran last. */
  prompt?: unknown;
  /** Subagents that the turn started still work. */
  delegated?: boolean;
}

export type ClaudeEvent = Pick<EventRecord, "source" | "type" | "payload" | "timestamp">;

const TURN_ENDS = ["Stop", "StopFailure"];

const fromSubagent = (payload: unknown) => !isRecord(payload) || Boolean(payload.agent_id);

const delegated = ({ background_tasks: tasks }: Record<string, unknown>) =>
  Array.isArray(tasks) && tasks.some(({ type }) => type === "subagent" || type === "workflow");

function startsTerminal({ type, payload }: ClaudeEvent) {
  const source = isRecord(payload) && payload.source;
  return type === "SessionStart" && source !== "compact" && source !== "clear";
}

/** The transcript proves what a hook could not say: a turn went on, ended or was interrupted. */
function lineState({ type, payload }: ClaudeEvent): ClaudeTurn["state"] | undefined {
  if (!(isRecord(payload) && isRecord(payload.message)) || payload.isSidechain) return;
  const { content, stop_reason: reason } = payload.message;
  if (type === "assistant")
    return reason === "tool_use" ? "working" : reason === "end_turn" ? "ready" : undefined;
  const text = Array.isArray(content) && isRecord(content[0]) ? content[0].text : content;
  return typeof text === "string" && text.startsWith("[Request interrupted by user")
    ? "ready"
    : undefined;
}

export function followTurn(turn: ClaudeTurn | undefined, event: ClaudeEvent) {
  const { source, type, payload, timestamp } = event;
  if (!isRecord(payload) || fromSubagent(payload)) return turn;
  const prompt = payload.prompt_id;
  const change = (state: ClaudeTurn["state"]): ClaudeTurn => ({ state, since: timestamp, prompt });
  if (source === "transcript") {
    const state = lineState(event);
    // The reader can be behind the hooks.
    const news = state && state !== turn?.state && !(turn && timestamp <= turn.since);
    return news ? change(state) : turn;
  }
  if (TURN_ENDS.includes(type))
    return {
      ...change(type === "StopFailure" ? "failed" : "ready"),
      delegated: delegated(payload),
    };
  // Claude takes the next prompt before this hook has run.
  if (type === "Interrupt")
    return turn?.state === "working" && turn.prompt && turn.prompt !== prompt
      ? turn
      : change("ready");
  // Claude can compact in the middle of a turn.
  if (type === "SessionStart") return payload.source === "compact" ? turn : change("ready");
  // This hook does not hold Claude up, so a short turn can end before it arrives. A prompt that
  // waits in the queue has the ID of the turn that runs.
  if (type === "UserPromptSubmit")
    return prompt && prompt === turn?.prompt ? turn : change("working");
  const idle = type === "Notification" && claudePrompt(payload) === "idle_prompt";
  return idle && turn?.state !== "ready" && turn?.state !== "failed" ? change("ready") : turn;
}

export function observe(before: ObservedModel | undefined, { payload, timestamp }: ClaudeEvent) {
  if (!isRecord(payload) || fromSubagent(payload)) return before;
  const model = isModelId(payload.model) ? payload.model : undefined;
  const level = isRecord(payload.effort) ? payload.effort.level : undefined;
  const effort = typeof level === "string" ? level : undefined;
  if (!(model || effort)) return before;
  const same = !model || model === before?.model;
  return {
    ...(same && before),
    ...(model && { model }),
    ...(effort && { effort }),
    at: timestamp.toISOString(),
  };
}

/** Both facts again from the saved events, for a terminal that outlived the daemon. */
export function readClaudeState(db: Database, session: SessionHandle) {
  const hooks: EventRecord[] = [];
  for (const event of ownHooks(db, session)) {
    if (fromSubagent(event.payload)) continue;
    hooks.push(event);
    if (TURN_ENDS.includes(event.type) || startsTerminal(event)) break;
  }
  let turn = hooks.reverse().reduce(followTurn, undefined as ClaudeTurn | undefined);
  for (const line of recent(db, session.id, "transcript")) {
    if (turn && line.timestamp <= turn.since) break;
    if (!lineState(line)) continue;
    turn = followTurn(turn, line);
    break;
  }
  return { turn, observed: hooks.reduce(observe, undefined as ObservedModel | undefined) };
}
