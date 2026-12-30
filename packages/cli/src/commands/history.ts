import { parseArgs } from "node:util";
import {
  type HistoryEntry,
  type HistoryPage,
  historyProblem,
  terminalJson,
} from "../../../core/src/history";
import { daemonPost, getSocketPath } from "../lib/api";
import { terminalText } from "../lib/format";
import { resolveSessionId } from "../lib/sessionId";

const numeric = ["before", "after", "around", "limit"] as const;

export function parseHistoryOptions(args: string[]) {
  const { values, positionals, tokens } = parseArgs({
    args,
    allowPositionals: true,
    tokens: true,
    options: {
      socket: { type: "string", short: "s" },
      events: { type: "boolean" },
      search: { type: "string" },
      role: { type: "string" },
      source: { type: "string" },
      before: { type: "string" },
      after: { type: "string" },
      around: { type: "string" },
      limit: { type: "string" },
      json: { type: "boolean" },
    },
  });
  if (positionals.length !== 1 || !positionals[0])
    throw new Error("Usage: codepiper history <session-id> [options]");
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    if (seen.has(token.name)) throw new Error(`Supply --${token.name} only once.`);
    seen.add(token.name);
  }
  if (values.socket !== undefined && !values.socket.trim())
    throw new Error("--socket requires a path.");
  const { events, search, role, source, socket = getSocketPath(), json } = values;
  const query: Record<string, unknown> = { view: events ? "events" : "logs" };
  if (search !== undefined) query.q = search;
  if (role !== undefined) query.role = role;
  if (source !== undefined) query.source = source;
  for (const key of numeric) {
    const value = values[key];
    if (value === undefined) continue;
    if (!/^\d+$/.test(value)) throw new Error(`--${key} requires an integer.`);
    query[key] = Number(value);
  }
  const problem = historyProblem(query);
  if (problem) throw new Error(problem);
  return { id: positionals[0], socket, json, query };
}

export function formatEntry(entry: HistoryEntry) {
  const { id, timestamp, source, type, role, model, text, clippedStart, clippedEnd } = entry;
  const title = [`#${id}`, new Date(timestamp).toLocaleString(), source, role ?? type, model]
    .filter(Boolean)
    .join("  ");
  return `${terminalText(title)}\n${clippedStart ? "…" : ""}${terminalText(text)}${clippedEnd ? "…" : ""}`;
}

export function formatHistory({ entries, scanned, older, newer }: HistoryPage) {
  const lines = entries.map(formatEntry);
  if (!lines.length)
    lines.push(scanned ? `No matches in ${scanned} scanned events.` : "No history in this range.");
  const cursors = [];
  if (older != null) cursors.push(`Older: --before ${older}`);
  if (newer != null) cursors.push(`Newer: --after ${newer}`);
  if (cursors.length) lines.push(cursors.join("    "));
  return lines.join("\n\n");
}

export async function runHistoryCommand(args: string[]) {
  const { id, socket, json, query } = parseHistoryOptions(args);
  const sessionId = await resolveSessionId(id, socket);
  const read = (cursor: object) =>
    daemonPost<HistoryPage>(`/sessions/${sessionId}/history`, { ...query, ...cursor }, { socket });
  let page = await read({});
  let stopped = false;
  const stop = () => {
    stopped = true;
  };
  process.once("SIGINT", stop);
  try {
    // An empty page can have more behind it.
    while (!(page.entries.length || stopped)) {
      const { older, newer, scanned } = page;
      if (older === null && newer === null) break;
      if (process.stderr.isTTY)
        process.stderr.write(`\r${scanned.toLocaleString()} events searched. Ctrl+C stops.`);
      page = await read(older === null ? { after: newer } : { before: older });
      page.scanned += scanned;
    }
  } finally {
    process.off("SIGINT", stop);
    if (process.stderr.isTTY) process.stderr.write("\r\x1b[K");
  }
  console.log(json ? terminalJson(page, 2) : formatHistory(page));
}
