import type { Event } from "../../types/api";

export interface ToolUseBlock {
  id?: string;
  name: string;
  input: string;
  result?: { content: string; isError: boolean };
}

interface ConversationMessage {
  id: number;
  role: "user" | "assistant" | "system" | "command";
  content: string;
  toolUses: ToolUseBlock[];
  timestamp: Date;
  tokens?: { input: number; output: number };
  costUsd?: number;
  model?: string;
  thinkingContent?: string;
  commandName?: string;
  commandArgs?: string;
  commandStdout?: string;
  commandStderr?: string;
}

type RecordValue = Record<string, unknown>;

function record(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

function number(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function decode(payload: unknown) {
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch {
      return;
    }
  }
  return record(payload) ? payload : undefined;
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(contentText).filter(Boolean).join("\n");
  if (!record(content)) return "";
  if (content.type === "image") return "[Image]";
  return !content.type || content.type === "text" ? text(content.text) : "";
}

function tag(content: string, name: string) {
  const open = `<${name}>`;
  const start = content.indexOf(open);
  if (start === -1) return;
  const end = content.indexOf(`</${name}>`, start + open.length);
  if (end !== -1) return content.slice(start + open.length, end).trim();
}

function stripAnsi(value: string) {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escape sequences contain ESC.
  return value.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "");
}

function visibleText(value: string) {
  return value.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
}

// The history window is newest first. Tool results arrive in subsequent user records.
export function parseTranscriptEvents(events: Event[]): ConversationMessage[] {
  const messages: ConversationMessage[] = [];
  const tools = new Map<string, ToolUseBlock>();
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.source !== "transcript") continue;
    const payload = decode(event.payload);
    if (!payload || payload.isMeta) continue;
    const role = event.type || payload.type;
    if (role !== "user" && role !== "assistant" && role !== "system") continue;
    if (role === "system" && ["turn_duration", "stop_hook_summary"].includes(text(payload.subtype)))
      continue;
    const message = record(payload.message) ? payload.message : payload;
    const content = message.content ?? payload.content ?? payload.text;
    const blocks = Array.isArray(content) ? content.filter(record) : [];
    const body = visibleText(contentText(content));
    const base = { id: event.id, timestamp: new Date(event.timestamp), toolUses: [] };
    if (role === "assistant") {
      const toolUses: ToolUseBlock[] = [];
      const thinking: string[] = [];
      for (const block of blocks) {
        if (block.type === "thinking") thinking.push(text(block.thinking) || text(block.text));
        if (block.type !== "tool_use") continue;
        const tool = {
          id: text(block.id),
          name: text(block.name) || "Tool",
          input:
            typeof block.input === "string"
              ? block.input
              : JSON.stringify(block.input ?? {}, null, 2),
        };
        toolUses.push(tool);
        if (tool.id) tools.set(tool.id, tool);
      }
      const thinkingContent = thinking.join("\n").trim();
      if (!(body || thinkingContent || toolUses.length)) continue;
      const usage = message.usage ?? payload.usage;
      messages.push({
        ...base,
        role,
        content: body,
        toolUses,
        thinkingContent,
        tokens: record(usage)
          ? {
              input: number(usage.input_tokens) ?? 0,
              output: number(usage.output_tokens) ?? 0,
            }
          : undefined,
        costUsd: number(payload.costUSD ?? payload.cost_usd),
        model: text(message.model ?? payload.model),
      });
      continue;
    }

    for (const block of blocks) {
      if (block.type !== "tool_result") continue;
      const tool = tools.get(text(block.tool_use_id));
      if (!tool) continue;
      const output = visibleText(contentText(block.content));
      tool.result = {
        content: tag(output, "persisted-output") ?? output,
        isError: block.is_error === true,
      };
    }
    if (role === "user" || payload.subtype === "local_command") {
      if (body.includes("<local-command-caveat>")) continue;
      const commandName = tag(body, "command-name");
      if (commandName) {
        messages.push({
          ...base,
          role: "command",
          content: "",
          commandName,
          commandArgs: tag(body, "command-args"),
        });
        continue;
      }
      const previous = messages[messages.length - 1];
      const stdout = tag(body, "local-command-stdout");
      const stderr = tag(body, "local-command-stderr");
      if (previous?.role === "command" && (stdout !== undefined || stderr !== undefined)) {
        if (stdout !== undefined) previous.commandStdout = stripAnsi(stdout);
        if (stderr !== undefined) previous.commandStderr = stripAnsi(stderr);
        continue;
      }
    }
    const value = payload.subtype === "compact_boundary" ? "Conversation compacted" : body;
    if (value) messages.push({ ...base, role, content: value });
  }
  return messages;
}
