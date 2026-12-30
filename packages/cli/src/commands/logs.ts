import { setTimeout as delay } from "node:timers/promises";
import {
  type HistorySource,
  messageText,
  readMessage,
  terminalJson,
} from "../../../core/src/history";
import { daemonJson, getSocketPath } from "../lib/api";
import { commandValue } from "../lib/args";
import { resolveSessionId } from "../lib/sessionId";
import { formatEntry } from "./history";

export interface LogsOptions {
  sessionId: string;
  socket: string;
  follow?: boolean;
  tail: number;
  since?: string;
  format: "pretty" | "json" | "text";
  source?: string;
  type?: string;
  showMessages?: boolean;
}

interface LogEvent {
  id: number;
  sessionId: string;
  timestamp: string;
  source: HistorySource;
  type: string;
  payload: unknown;
}

const VALID_FORMATS = ["pretty", "json", "text"];

export function parseLogsOptions(args: string[]): LogsOptions {
  let sessionId: string | undefined;
  let socket = getSocketPath();
  let follow = false;
  let tail = 100;
  let since: string | undefined;
  let format: "pretty" | "json" | "text" = "pretty";
  let source: string | undefined;
  let type: string | undefined;
  let showMessages = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) {
      continue;
    }

    if (arg === "--socket" || arg === "-s") {
      socket = commandValue(args, i, arg);
      i++;
    } else if (arg === "--follow" || arg === "-f") {
      follow = true;
    } else if (arg === "--tail" || arg === "-n") {
      const tailValue = commandValue(args, i, arg, true);
      tail = Number(tailValue);
      if (!(/^\d+$/.test(tailValue) && Number.isSafeInteger(tail))) {
        throw new Error("--tail requires a non-negative event count.");
      }
      i++;
    } else if (arg === "--since") {
      since = commandValue(args, i, arg, true);
      i++;
    } else if (arg === "--format") {
      const formatValue = commandValue(args, i, arg);
      i++;
      if (!VALID_FORMATS.includes(formatValue)) {
        throw new Error(
          `Invalid format: ${formatValue}. Valid options: ${VALID_FORMATS.join(", ")}`
        );
      }
      format = formatValue as "pretty" | "json" | "text";
    } else if (arg === "--source") {
      source = commandValue(args, i, arg);
      i++;
    } else if (arg === "--type") {
      type = commandValue(args, i, arg);
      i++;
    } else if (arg === "--messages" || arg === "-m") {
      showMessages = true;
    } else if (arg === "--") {
      sessionId ??= args[i + 1];
      break;
    } else if (arg.startsWith("-")) {
      throw new Error("Unknown option. Check logs --help.");
    } else if (!sessionId) {
      sessionId = arg;
    }
  }

  if (!sessionId) {
    throw new Error("session-id is required");
  }

  const options: LogsOptions = {
    sessionId,
    socket,
    follow,
    tail,
    format,
    showMessages,
  };
  if (since !== undefined) {
    options.since = since;
  }
  if (source !== undefined) {
    options.source = source;
  }
  if (type !== undefined) {
    options.type = type;
  }

  return options;
}

async function readPage(
  options: LogsOptions,
  query: { order: "asc" | "desc"; limit: number; since?: string; before?: string },
  signal?: AbortSignal
) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query))
    if (value !== undefined) params.set(key, String(value));
  if (options.source) params.set("source", options.source);
  if (options.type) params.set("type", options.type);
  return daemonJson<{ events: LogEvent[]; hasMore?: boolean }>(
    `/sessions/${options.sessionId}/events?${params}`,
    { method: "GET", socket: options.socket, ...(signal && { signal }) }
  );
}

/** Reads up to `tail` events: the first ones after `since`, or else the newest. */
export async function fetchLogs(options: LogsOptions, signal?: AbortSignal) {
  const events: LogEvent[] = [];
  const forward = options.since !== undefined;
  let cursor = options.since;
  let more = true;
  while (more && events.length < options.tail) {
    const page = await readPage(
      options,
      {
        order: forward ? "asc" : "desc",
        limit: options.tail - events.length,
        ...(cursor !== undefined && { [forward ? "since" : "before"]: cursor }),
      },
      signal
    );
    events.push(...page.events);
    more = !!page.hasMore && page.events.length > 0;
    cursor = String(events.at(-1)?.id);
  }
  return { events: forward ? events : events.reverse(), more };
}

function conversation(options: LogsOptions) {
  return options.format === "text" || options.showMessages;
}

const PREVIEW_LENGTH = 200;

function formatEvent(event: LogEvent, options: LogsOptions): string | undefined {
  if (options.format === "json") return terminalJson(event);
  const { payload, ...row } = event;
  const message = row.source === "transcript" ? readMessage(row.type, payload) : undefined;
  const words = conversation(options);
  if (words && message?.role !== "user" && message?.role !== "assistant") return;
  const text = message
    ? messageText(words ? { ...message, tools: [], results: [] } : message)
    : JSON.stringify(payload);
  if (words && !text) return;
  const length = words ? text.length : PREVIEW_LENGTH;
  const entry = {
    ...row,
    ...(message && { role: message.role }),
    ...(message?.model && { model: message.model }),
    text: text.slice(0, length),
    clippedStart: false,
    clippedEnd: text.length > length,
  };
  return `${formatEntry(entry)}\n`;
}

export async function followLogs(options: LogsOptions, signal: AbortSignal): Promise<void> {
  const write = (event: LogEvent) => {
    const line = formatEvent(event, options);
    if (line !== undefined) console.log(line);
  };
  try {
    let since = options.since;
    if (since === undefined) {
      // A zero-length tail still needs the last matching ID to start at the live edge.
      const tail = Math.max(1, options.tail);
      const { events } = await fetchLogs({ ...options, tail }, signal);
      since = String(events.at(-1)?.id ?? 0);
      for (const event of options.tail ? events : []) {
        if (signal.aborted) return;
        write(event);
      }
    }
    while (!signal.aborted) {
      const query = { order: "asc" as const, limit: 200, since };
      const { events, hasMore } = await readPage(options, query, signal);
      const previous: string = since;
      for (const event of events) {
        if (signal.aborted) return;
        if (event.id <= Number(since)) continue;
        since = String(event.id);
        write(event);
      }
      if (!hasMore || since === previous) await delay(1000, undefined, { signal });
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}

export async function runLogsCommand(args: string[]): Promise<void> {
  const options = parseLogsOptions(args);
  options.sessionId = await resolveSessionId(options.sessionId, options.socket);
  if (options.follow) {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    try {
      if (options.format !== "json")
        console.log(`Following logs for session ${options.sessionId}. Press Ctrl+C to stop.\n`);
      await followLogs(options, controller.signal);
    } finally {
      process.off("SIGINT", stop);
    }
    return;
  }

  const { events, more } = await fetchLogs(options);
  if (options.since !== undefined && more && events.length)
    console.error(`More events follow. Continue with --since ${events.at(-1)?.id}.`);
  if (options.format === "json") {
    console.log(terminalJson(events, 2));
    return;
  }
  let count = 0;
  for (const event of events) {
    const line = formatEvent(event, options);
    if (line === undefined) continue;
    console.log(line);
    count++;
  }
  const name = conversation(options) ? "message" : "event";
  console.log(count ? `Total: ${count} ${name}(s)` : `No ${name}s found.`);
}
