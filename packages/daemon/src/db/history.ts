import type { Database, SQLQueryBindings } from "bun:sqlite";
import {
  HISTORY_PAGE_SIZE,
  type HistoryEntry,
  type HistoryPage,
  type HistoryQuery,
  type HistorySource,
  historyNeedle,
  messageText,
  readMessage,
} from "../../../core/src/history";
import { isRecord } from "../../../core/src/isRecord";
import { transcriptTime, transcriptUsage } from "../sessions/transcriptUsage";
import type { EventRecord, GetEventsOptions } from "./db";

const SCAN_ROWS = 1000;
const SCAN_BYTES = 4 * 1024 * 1024;
const PREVIEW_LENGTH = 8192;
const EVENT_BYTES = 1024 * 1024;

interface Row {
  id: number;
  ts: number;
  source: HistorySource;
  type: string;
  payload_json: string;
}

function parsePayload(row: Row): unknown {
  try {
    return JSON.parse(row.payload_json);
  } catch {
    return;
  }
}

/** When it was said. Older builds stored the time at which they read the line. */
function saidAt(row: Row, payload: unknown) {
  const said =
    row.source === "transcript" && isRecord(payload) && transcriptTime(payload.timestamp);
  return said || new Date(row.ts);
}

function transcript(row: Row) {
  // Attachments are many and large. Only this kind holds something that a person typed.
  if (row.type === "attachment" && !row.payload_json.includes('"queued_command"')) return;
  const payload = parsePayload(row);
  const message = readMessage(row.type, payload);
  const text = message && messageText(message);
  if (text) return { ...message, text, payload };
}

/** Every row of a reply repeats its usage. Show it once, on the last row. */
function usageOf(db: Database, sessionId: string, row: Row, payload: unknown) {
  const usage = transcriptUsage(payload);
  if (!usage) return;
  const last =
    usage.messageId &&
    db
      .query<{ id: number | null }, [string, string]>(
        "SELECT MAX(event_id) AS id FROM token_usage WHERE message_id=? AND session_id=?"
      )
      .get(usage.messageId, sessionId)?.id;
  if (last && last !== row.id) return;
  const cached = usage.cacheReadInputTokens + usage.cacheCreationInputTokens;
  return {
    prompt: usage.promptTokens,
    completion: usage.completionTokens,
    ...(cached && { cached }),
  };
}

function asEntry(
  db: Database,
  sessionId: string,
  row: Row,
  query: HistoryQuery,
  match?: RegExp
): HistoryEntry | undefined {
  if (query.source && row.source !== query.source) return;
  const logs = query.view === "logs";
  if (logs && row.source !== "transcript") return;
  const message = logs ? transcript(row) : undefined;
  if (logs && (!message || (query.role && message.role !== query.role))) return;
  const stored = message?.text ?? row.payload_json;
  const text = match ? stored.normalize("NFD") : stored;
  const found = match?.exec(text);
  if (match && !found && (logs || !match.test(row.type))) return;
  let start = Math.max(0, (found?.index ?? 0) - 512);
  if (text.length <= PREVIEW_LENGTH) start = 0;
  if (start && /[\uDC00-\uDFFF]/u.test(text.charAt(start))) start--;
  let end = Math.min(start + PREVIEW_LENGTH, text.length);
  if (end < text.length && /[\uDC00-\uDFFF]/u.test(text.charAt(end))) end--;
  const tokens =
    message?.role === "assistant" ? usageOf(db, sessionId, row, message.payload) : undefined;
  return {
    id: row.id,
    timestamp: saidAt(row, message?.payload ?? parsePayload(row)).toISOString(),
    type: row.type,
    source: row.source,
    ...(message && { role: message.role }),
    ...(message?.model && { model: message.model }),
    ...(tokens && { tokens }),
    text: text.slice(start, end).normalize("NFC"),
    clippedStart: start > 0,
    clippedEnd: end < text.length,
  };
}

export function lastEventId(db: Database, sessionId: string) {
  return (
    db
      .query<{ id: number }, [string]>(
        "SELECT id FROM events WHERE session_id = ? ORDER BY id DESC LIMIT 1"
      )
      .get(sessionId)?.id ?? 0
  );
}

export function readHistory(
  db: Database,
  id: string,
  query: HistoryQuery
): HistoryPage | undefined {
  const limit = query.limit ?? HISTORY_PAGE_SIZE;
  const match = query.q ? historyNeedle(query.q, query.view === "events") : undefined;
  const head = lastEventId(db, id);
  const result: HistoryPage = { entries: [], older: null, newer: null, scanned: 0, head };

  let bytes = 0;
  function scan(direction: "older" | "newer", cursor: number, count: number) {
    const older = direction === "older";
    const rows = db.query<Row, [string, number, number]>(`
      SELECT id, ts, source, type, payload_json FROM events
      WHERE session_id = ? AND id ${older ? "<" : ">"} ?
      ORDER BY id ${older ? "DESC" : "ASC"} LIMIT ?
    `);
    let last = cursor;
    const entries: HistoryEntry[] = [];
    // Continue after the last row examined, even if a whole page only contained metadata.
    for (const row of rows.iterate(id, cursor, SCAN_ROWS + 1)) {
      if (entries.length === count || result.scanned >= SCAN_ROWS || bytes >= SCAN_BYTES) {
        result[direction] = last;
        break;
      }
      last = row.id;
      bytes += Buffer.byteLength(row.payload_json);
      result.scanned++;
      const entry = asEntry(db, id, row, query, match);
      if (entry) entries.push(entry);
    }
    if (older) result.entries.push(...entries);
    else result.entries.unshift(...entries.reverse());
  }

  if (query.around !== undefined) {
    const row = db
      .query<Row, [string, number]>(
        "SELECT id, ts, source, type, payload_json FROM events WHERE session_id = ? AND id = ?"
      )
      .get(id, query.around);
    if (!row) return;
    bytes = Buffer.byteLength(row.payload_json);
    const entry = asEntry(db, id, row, query);
    if (!entry) return;
    result.entries.push(entry);
    result.scanned++;
    const newer = Math.floor((limit - 1) / 2);
    scan("newer", query.around, newer);
    scan("older", query.around, limit - 1 - newer);
  } else if (query.after !== undefined) {
    scan("newer", query.after, limit);
  } else {
    scan("older", query.before ?? Number.MAX_SAFE_INTEGER, limit);
  }
  return result;
}

/** One page of whole events. It ends early after 1 MiB, so one reply cannot hold up the daemon. */
export function readEvents(
  db: Database,
  sessionId: string,
  { since, before, source, type, order, limit }: GetEventsOptions & { limit: number }
) {
  const filters: [string, SQLQueryBindings | undefined][] = [
    ["session_id = ?", sessionId],
    ["id > ?", since],
    ["id < ?", before],
    ["source = ?", source],
    ["type = ?", type],
  ];
  const used = filters.filter(([, value]) => value !== undefined);
  const rows = db.query<Row, SQLQueryBindings[]>(`
    SELECT id, ts, source, type, payload_json FROM events
    WHERE ${used.map(([sql]) => sql).join(" AND ")}
    ORDER BY id ${order === "desc" ? "DESC" : "ASC"} LIMIT ?
  `);
  const events: EventRecord[] = [];
  let bytes = 0;
  let hasMore = false;
  for (const row of rows.iterate(...used.map(([, value]) => value ?? null), limit + 1)) {
    if (events.length === limit || bytes >= EVENT_BYTES) {
      hasMore = true;
      break;
    }
    bytes += Buffer.byteLength(row.payload_json);
    const { id, source, type } = row;
    // An unreadable payload stays in the list, so that its ID can be a cursor.
    const payload = parsePayload(row) ?? {};
    events.push({ id, sessionId, timestamp: saidAt(row, payload), source, type, payload });
  }
  return { events, hasMore };
}
