import { type HistoryMessage, readMessage } from "@codepiper/core/src/history";
import { isRecord } from "@codepiper/core/src/isRecord";
import type { Event } from "../../types/api";

export interface ToolStep {
  name: string;
  input: unknown;
  result?: { text: string; isError: boolean };
}

export type Step = ToolStep | { thinking: string };

interface Tokens {
  input: number;
  cached: number;
  output: number;
}

export interface ConversationMessage {
  /** The last row that this message covers. */
  id: number;
  first: number;
  role: HistoryMessage["role"];
  content: string;
  steps: Step[];
  timestamp: Date;
  model?: string;
  tokens?: Tokens;
  command?: HistoryMessage["command"] & { stdout?: string; stderr?: string };
}

function count(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function addUsage(total: Tokens | undefined, usage: Record<string, unknown>): Tokens {
  const cached = count(usage.cache_read_input_tokens) + count(usage.cache_creation_input_tokens);
  return {
    input: (total?.input ?? 0) + count(usage.input_tokens),
    cached: (total?.cached ?? 0) + cached,
    output: (total?.output ?? 0) + count(usage.output_tokens),
  };
}

/** One line for all the steps between two texts, such as "3 steps: Read, Bash". */
export function stepsTitle(steps: Step[]) {
  const tools = steps.filter((step) => "name" in step);
  if (!tools.length) return "Thinking";
  const names = [...new Set(tools.map((tool) => tool.name))];
  const failed = tools.filter((tool) => tool.result?.isError).length;
  return [
    `${tools.length} step${tools.length === 1 ? "" : "s"}: ${names.slice(0, 4).join(", ")}`,
    names.length > 4 && `and ${names.length - 4} more`,
    failed && `(${failed} failed)`,
  ]
    .filter(Boolean)
    .join(" ");
}

// The history window is newest first. Tool results arrive in subsequent user records.
export function parseTranscriptEvents(events: Event[]): ConversationMessage[] {
  const messages: ConversationMessage[] = [];
  const tools = new Map<string, ToolStep>();
  const replies = new Map<
    unknown,
    { message: ConversationMessage; usage: Record<string, unknown> }
  >();
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.source !== "transcript") continue;
    const read = readMessage(event.type, event.payload);
    if (!read) continue;
    let message = messages[messages.length - 1];
    for (const { id, text, isError } of read.results) {
      const tool = tools.get(id);
      if (tool) tool.result = { text, isError };
      else if (!id && message?.command) message.command[isError ? "stderr" : "stdout"] = text;
    }
    if (read.role === "tool") continue;
    // Steps without words belong to the text before them.
    if (read.role !== "assistant" || read.text || message?.role !== "assistant") {
      message = {
        id: event.id,
        first: event.id,
        role: read.role,
        content: read.text,
        steps: [],
        timestamp: new Date(event.timestamp),
        model: read.model,
        command: read.command,
      };
      messages.push(message);
    }
    message.id = event.id;
    if (read.thinking.trim()) message.steps.push({ thinking: read.thinking.trim() });
    for (const { id, name, input } of read.tools) {
      const tool: ToolStep = { name, input };
      if (id) tools.set(id, tool);
      message.steps.push(tool);
    }
    // Every row of a reply repeats its usage. The last one counts.
    const reply = isRecord(event.payload.message) ? event.payload.message : {};
    if (isRecord(reply.usage)) replies.set(reply.id ?? event.id, { message, usage: reply.usage });
  }
  for (const { message, usage } of replies.values())
    message.tokens = addUsage(message.tokens, usage);
  return messages;
}
