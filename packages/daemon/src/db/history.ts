import type { Database } from "bun:sqlite";
import {
  HISTORY_PAGE_SIZE,
  HISTORY_ROLES,
  type HistoryEntry,
  type HistoryPage,
  type HistoryQuery,
  type HistorySource,
  historyMessage,
  historyNeedle,
} from "../../../core/src/history";
import { transcriptUsage } from "../sessions/transcriptUsage";

const SCAN_ROWS = 1000;
const SCAN_BYTES = 4 * 1024 * 1024;
const PREVIEW_LENGTH = 8192;

interface Row {
  id: number;
  ts: number;
  source: HistorySource;
  type: string;
  payload_json: string;
}

function transcript(row: Row) {
  let payload: unknown;
  try {
    payload = JSON.parse(row.payload_json);
  } catch {
    return;
  }
  const message = historyMessage(payload);
  if (!message) return;
  const usage = transcriptUsage(payload);
  return {
    ...message,
    tokens: usage && { prompt: usage.promptTokens, completion: usage.completionTokens },
  };
}

function asEntry(row: Row, query: HistoryQuery, match?: RegExp): HistoryEntry | undefined {
  if (query.role && row.type !== query.role) return;
  if (query.source && row.source !== query.source) return;
  const logs = query.view === "logs";
  if (logs && (row.source !== "transcript" || !HISTORY_ROLES.some((role) => role === row.type)))
    return;
  const message = logs ? transcript(row) : undefined;
  if (logs && !message) return;
  const stored = message?.text ?? row.payload_json;
  const text = match ? stored.normalize("NFD") : stored;
  const found = match?.exec(text);
  if (match && !found && (logs || !match.test(row.type))) return;
  let start = Math.max(0, (found?.index ?? 0) - 512);
  if (text.length <= PREVIEW_LENGTH) start = 0;
  if (start && /[\uDC00-\uDFFF]/u.test(text.charAt(start))) start--;
  let end = Math.min(start + PREVIEW_LENGTH, text.length);
  if (end < text.length && /[\uDC00-\uDFFF]/u.test(text.charAt(end))) end--;
  return {
    id: row.id,
    timestamp: new Date(row.ts).toISOString(),
    type: row.type,
    source: row.source,
    ...message,
    text: text.slice(start, end).normalize("NFC"),
    clippedStart: start > 0,
    clippedEnd: end < text.length,
  };
}

export function readHistory(
  db: Database,
  id: string,
  query: HistoryQuery
): HistoryPage | undefined {
  const limit = query.limit ?? HISTORY_PAGE_SIZE;
  const match = query.q ? historyNeedle(query.q, query.view === "events") : undefined;
  const head =
    db
      .query<{ id: number }, [string]>(
        "SELECT id FROM events WHERE session_id = ? ORDER BY id DESC LIMIT 1"
      )
      .get(id)?.id ?? 0;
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
      const entry = asEntry(row, query, match);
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
    const entry = asEntry(row, query);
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
