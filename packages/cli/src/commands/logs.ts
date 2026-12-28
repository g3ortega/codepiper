import { setTimeout as delay } from "node:timers/promises";
import { historyMessage } from "../../../core/src/history";
import { daemonJson, getSocketPath } from "../lib/api";
import { commandValue } from "../lib/args";
import { terminalText } from "../lib/format";
import { resolveSessionId } from "../lib/sessionId";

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
  source: string;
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
  order: "asc" | "desc",
  limit: number,
  since?: string,
  signal?: AbortSignal
) {
  const params = new URLSearchParams({ order, limit: String(limit) });
  if (since !== undefined) params.set("since", since);
  if (options.source) params.set("source", options.source);
  if (options.type) params.set("type", options.type);
  return daemonJson<{ events: LogEvent[]; hasMore?: boolean }>(
    `/sessions/${options.sessionId}/events?${params}`,
    { method: "GET", socket: options.socket, ...(signal && { signal }) }
  );
}

export async function fetchLogs(options: LogsOptions, signal?: AbortSignal): Promise<LogEvent[]> {
  if (options.tail === 0) return [];
  const { events } = await readPage(options, "desc", options.tail, options.since, signal);
  return events.reverse();
}

function conversation(options: LogsOptions) {
  return options.format === "text" || options.showMessages;
}

function formatEvent(event: LogEvent, options: LogsOptions): string | undefined {
  if (options.format === "json") return JSON.stringify(event);
  const { source, type, payload } = event;
  const timestamp = new Date(event.timestamp).toLocaleString();
  const isMessage = source === "transcript" && (type === "assistant" || type === "user");
  const body = isMessage ? historyMessage(payload)?.text : undefined;
  if (conversation(options)) {
    if (!body) return;
    const role = type === "user" ? "User" : "Assistant";
    return `\n[${timestamp}] ${role}:\n${terminalText(body)}\n${"─".repeat(80)}`;
  }

  let detail = "";
  if (body) {
    const message = terminalText(body);
    detail =
      type === "user"
        ? `👤 ${message}`
        : `📝 ${message.length > 200 ? `${message.slice(0, 200)}...` : message}`;
  } else if (source === "hook" && payload && typeof payload === "object") {
    const name =
      "hook_event_name" in payload
        ? payload.hook_event_name
        : "event" in payload
          ? payload.event
          : undefined;
    if (typeof name === "string") detail = `🪝 Event: ${terminalText(name)}`;
  } else if (!isMessage) {
    const raw = JSON.stringify(payload);
    if (raw && raw !== "{}")
      detail = terminalText(raw.length < 100 ? raw : JSON.stringify(payload, null, 2));
  }
  const header = `${timestamp} [${terminalText(source).padEnd(10)}] ${terminalText(type)}`;
  return detail ? `${header}\n  ${detail}\n` : `${header}\n`;
}

export async function followLogs(options: LogsOptions, signal: AbortSignal): Promise<void> {
  const write = (event: LogEvent) => {
    const line = formatEvent(event, options);
    if (line !== undefined) console.log(line);
  };
  try {
    // A zero-length tail still needs the last matching ID to start at the live edge.
    const initial = await fetchLogs({ ...options, tail: Math.max(1, options.tail) }, signal);
    let since = String(initial.at(-1)?.id ?? options.since ?? "0");
    if (options.tail) {
      for (const event of initial) {
        if (signal.aborted) return;
        write(event);
      }
    }
    while (!signal.aborted) {
      const { events, hasMore } = await readPage(options, "asc", 200, since, signal);
      const previous = since;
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

  const events = await fetchLogs(options);
  if (options.format === "json") {
    console.log(JSON.stringify(events, null, 2));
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
