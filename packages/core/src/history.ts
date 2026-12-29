import { isRecord } from "./isRecord";

export const HISTORY_PAGE_SIZE = 25;
export const MAX_HISTORY_PAGE_SIZE = 50;
export const MAX_HISTORY_QUERY_LENGTH = 256;
export const HISTORY_ROLES = ["user", "assistant", "system"] as const;
export const HISTORY_SOURCES = ["hook", "pty", "transcript", "statusline"] as const;

export type HistoryRole = (typeof HISTORY_ROLES)[number];
export type HistorySource = (typeof HISTORY_SOURCES)[number];

export interface HistoryQuery {
  view: "logs" | "events";
  q?: string;
  role?: HistoryRole;
  source?: HistorySource;
  before?: number;
  after?: number;
  around?: number;
  limit?: number;
}

export interface HistoryEntry {
  id: number;
  timestamp: string;
  source: HistorySource;
  type: string;
  text: string;
  clippedStart: boolean;
  clippedEnd: boolean;
  model?: string;
  tokens?: { prompt: number; completion: number };
}

export interface HistoryPage {
  entries: HistoryEntry[];
  older: number | null;
  newer: number | null;
  scanned: number;
  head: number;
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(messageText).filter(Boolean).join("\n");
  if (!isRecord(content)) return "";
  if (content.type === "tool_use" && typeof content.name === "string")
    return `[Tool: ${content.name}]`;
  if (content.type === "tool_result") return messageText(content.content);
  if (content.type === "image") return "[Image]";
  if ((!content.type || content.type === "text") && typeof content.text === "string")
    return content.text;
  return content.type ? "" : JSON.stringify(content);
}

export function historyMessage(payload: unknown) {
  if (typeof payload === "string") return payload.trim() ? { text: payload } : undefined;
  if (!isRecord(payload) || payload.isMeta) return;
  const message = isRecord(payload.message) ? payload.message : payload;
  const content = message.content ?? payload.content ?? payload.text;
  const text =
    payload.subtype === "compact_boundary" ? "Conversation compacted" : messageText(content);
  if (!text.trim()) return;
  return typeof message.model === "string"
    ? { text, model: message.model.slice(0, 256) }
    : { text };
}

const ACCENTS = "[\\u0300-\\u036f]";
// In NFD these marks turn a Japanese or Korean letter into another letter.
const OTHER_LETTER = "(?![\\u11a8-\\u11ff\\u3099\\u309a])";

/** Finds a query in NFD text without regard to accents or case. `json` also reads the backslashes that JSON adds. */
export function historyNeedle(query: string, json = false) {
  const text = query.normalize("NFD");
  const pattern = (text.replace(new RegExp(ACCENTS, "g"), "") || text)
    .match(/\s+|\S/gu)
    ?.map((part) => {
      if (!part.trim()) return json ? "(?:\\s|\\\\+[nrt])+" : "\\s+";
      if (json && part === '"') return '\\\\*"';
      if (json && part === "\\") return "\\\\+";
      return `${part.replace(/[.*+?^{}$()|[\]\\/]/, "\\$&")}${ACCENTS}*`;
    });
  return new RegExp(`${pattern?.join("")}${OTHER_LETTER}`, "iu");
}

const keys = new Set(["view", "q", "role", "source", "before", "after", "around", "limit"]);

export function historyProblem(body: unknown): string | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "Supply a history query.";
  if (Object.keys(body).some((key) => !keys.has(key))) return "Unknown history option.";
  const { view, q, role, source, before, after, around, limit } = body as HistoryQuery;
  if (view !== "logs" && view !== "events") return "Choose logs or events.";
  if (
    q !== undefined &&
    (typeof q !== "string" || q.length > MAX_HISTORY_QUERY_LENGTH || q.includes("\0"))
  ) {
    return `Use up to ${MAX_HISTORY_QUERY_LENGTH} characters of search text.`;
  }
  if (role !== undefined && (view !== "logs" || !HISTORY_ROLES.includes(role))) {
    return "Use a user, assistant or system role in logs.";
  }
  if (source !== undefined && (view !== "events" || !HISTORY_SOURCES.includes(source))) {
    return "Use a hook, pty, statusline or transcript source in events.";
  }
  if (
    limit !== undefined &&
    (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_HISTORY_PAGE_SIZE)
  ) {
    return `Limit must be between 1 and ${MAX_HISTORY_PAGE_SIZE}.`;
  }
  const cursors = [before, after, around].filter((cursor) => cursor !== undefined);
  if (cursors.length > 1) return "Use a single history cursor.";
  if (
    cursors.some(
      (cursor) => !Number.isSafeInteger(cursor) || cursor < (after === undefined ? 1 : 0)
    )
  ) {
    return "Invalid history cursor.";
  }
  if (around !== undefined && (q !== undefined || source || role)) {
    return "Open context without filters.";
  }
}
