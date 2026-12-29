import { isRecord } from "./isRecord";

export const HISTORY_PAGE_SIZE = 25;
export const MAX_HISTORY_PAGE_SIZE = 50;
export const MAX_HISTORY_QUERY_LENGTH = 256;
export const HISTORY_ROLES = ["user", "assistant", "tool", "system"] as const;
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
  role?: HistoryRole;
  text: string;
  clippedStart: boolean;
  clippedEnd: boolean;
  model?: string;
  tokens?: { prompt: number; completion: number; cached?: number };
}

export interface HistoryPage {
  entries: HistoryEntry[];
  older: number | null;
  newer: number | null;
  scanned: number;
  head: number;
}

export interface HistoryMessage {
  role: HistoryRole;
  text: string;
  command?: { name: string; args: string };
  thinking: string;
  tools: { id: string; name: string; input: unknown }[];
  results: { id: string; text: string; isError: boolean }[];
  model?: string;
}

function string(value: unknown) {
  return typeof value === "string" ? value : "";
}

function blockText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(blockText).filter(Boolean).join("\n");
  if (!isRecord(content)) return "";
  if (content.type === "image") return "[Image]";
  if (!content.type || content.type === "text") {
    return typeof content.text === "string" || content.type
      ? string(content.text)
      : JSON.stringify(content);
  }
  return "";
}

function cleanText(content: unknown) {
  return (
    blockText(content)
      // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escape sequences contain ESC.
      .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "")
      .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
      .trim()
  );
}

function tag(text: string, name: string) {
  const start = text.indexOf(`<${name}>`);
  const end = text.indexOf(`</${name}>`, start);
  return start < 0 || end < 0 ? "" : text.slice(start + name.length + 2, end).trim();
}

/** Claude Code writes its own commands and `!` shell lines as tagged text of the person. */
function readCommand(text: string) {
  if (
    !/^<(command-(name|message)|local-command-(caveat|stdout|stderr)|bash-(input|stdout|stderr))>/.test(
      text
    )
  )
    return;
  const shell = tag(text, "bash-input");
  const name = shell ? "!" : tag(text, "command-name");
  const output = (name: string, isError: boolean) => ({ id: "", text: tag(text, name), isError });
  return {
    command: name ? { name, args: shell || tag(text, "command-args") } : undefined,
    results: [
      output("local-command-stdout", false),
      output("bash-stdout", false),
      output("local-command-stderr", true),
      output("bash-stderr", true),
    ].filter((result) => result.text),
  };
}

/** Reads what one transcript row says and who says it. Rows without anything to read return nothing. */
export function readMessage(type: string, payload: unknown): HistoryMessage | undefined {
  const row = typeof payload === "string" ? { content: payload } : payload;
  if (!isRecord(row) || row.isMeta) return;
  // A prompt that someone typed while Claude worked is stored only as this attachment.
  const queued =
    type === "attachment" && isRecord(row.attachment) && row.attachment.type === "queued_command"
      ? row.attachment
      : undefined;
  if (queued?.isMeta || !(queued || ["user", "assistant", "system"].includes(type))) return;
  const message = isRecord(row.message) ? row.message : row;
  const content = queued ? queued.prompt : (message.content ?? row.content ?? row.text);
  const read: HistoryMessage = {
    role: type === "assistant" || type === "system" ? type : "user",
    text: row.subtype === "compact_boundary" ? "Conversation compacted" : cleanText(content),
    thinking: "",
    tools: [],
    results: [],
  };
  if (typeof message.model === "string") read.model = message.model.slice(0, 256);
  for (const block of [content].flat().filter(isRecord)) {
    const kind = string(block.type);
    if (kind === "thinking") read.thinking += string(block.thinking) || string(block.text);
    if (kind.endsWith("tool_use"))
      read.tools.push({
        id: string(block.id),
        name: string(block.name) || "Tool",
        input: block.input,
      });
    if (kind.endsWith("tool_result")) {
      const text = cleanText(block.content);
      read.results.push({
        id: string(block.tool_use_id),
        text: tag(text, "persisted-output") || text,
        isError: block.is_error === true,
      });
    }
  }
  if (type !== "assistant") {
    const local = readCommand(read.text);
    if (local) Object.assign(read, local, { role: "user", text: "" });
    const origin = (queued ?? row).origin;
    if (
      row.isCompactSummary ||
      row.promptSource === "system" ||
      (isRecord(origin) && origin.kind !== "human") ||
      read.text.startsWith("[Request interrupted by user")
    )
      read.role = "system";
    if (read.results.length && !read.text) read.role = "tool";
  }
  if (read.text || read.command || read.thinking || read.tools.length || read.results.length)
    return read;
}

/** What a tool step worked on, such as its command or file. */
export function toolTarget(input: unknown) {
  if (!isRecord(input)) return "";
  const keys = ["command", "file_path", "path", "pattern", "query", "url", "description"];
  return string(keys.map((key) => input[key]).find((value) => value && typeof value === "string"));
}

/** A message as lines of text. Thinking is left out. */
export function messageText({ text, command, tools, results }: HistoryMessage) {
  return [
    command && `${command.name} ${command.args}`.trim(),
    text,
    ...tools.map(({ name, input }) => `[Tool: ${name}] ${toolTarget(input)}`.trim()),
    ...results.map((result) => result.text),
  ]
    .filter(Boolean)
    .join("\n");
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
    return "Use a user, assistant, tool or system role in logs.";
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
