import { type HistoryMessage, readMessage } from "@codepiper/core/src/history";
import { isRecord } from "@codepiper/core/src/isRecord";
import type { Event } from "../../types/api";

export interface ToolUseBlock {
  name: string;
  input: string;
  result?: { text: string; isError: boolean };
}

export interface ConversationMessage {
  id: number;
  role: HistoryMessage["role"];
  content: string;
  thinkingContent: string;
  toolUses: ToolUseBlock[];
  timestamp: Date;
  model?: string;
  tokens?: { input: number; cached: number; output: number };
  command?: HistoryMessage["command"] & { stdout?: string; stderr?: string };
}

function count(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function usageOf(usage: unknown) {
  if (!isRecord(usage)) return;
  return {
    input: count(usage.input_tokens),
    cached: count(usage.cache_read_input_tokens) + count(usage.cache_creation_input_tokens),
    output: count(usage.output_tokens),
  };
}

// The history window is newest first. Tool results arrive in subsequent user records.
export function parseTranscriptEvents(events: Event[]): ConversationMessage[] {
  const messages: ConversationMessage[] = [];
  const tools = new Map<string, ToolUseBlock>();
  const replies = new Map<string, ConversationMessage>();
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.source !== "transcript") continue;
    const read = readMessage(event.type, event.payload);
    if (!read) continue;
    const previous = messages[messages.length - 1];
    for (const { id, text, isError } of read.results) {
      const tool = tools.get(id);
      if (tool) tool.result = { text, isError };
      else if (!id && previous?.command) previous.command[isError ? "stderr" : "stdout"] = text;
    }
    if (read.role === "tool") continue;
    const message: ConversationMessage = {
      id: event.id,
      role: read.role,
      content: read.text,
      thinkingContent: read.thinking.trim(),
      toolUses: read.tools.map(({ id, name, input }) => {
        const tool: ToolUseBlock = {
          name,
          input: typeof input === "string" ? input : JSON.stringify(input ?? {}, null, 2),
        };
        if (id) tools.set(id, tool);
        return tool;
      }),
      timestamp: new Date(event.timestamp),
      model: read.model,
      command: read.command,
    };
    if (read.role === "assistant") {
      const reply = isRecord(event.payload.message) ? event.payload.message : {};
      message.tokens = usageOf(reply.usage);
      // Every row of a reply repeats its usage. Show it once, on the last row.
      if (typeof reply.id === "string") {
        const earlier = replies.get(reply.id);
        if (earlier) earlier.tokens = undefined;
        replies.set(reply.id, message);
      }
    }
    messages.push(message);
  }
  return messages;
}
