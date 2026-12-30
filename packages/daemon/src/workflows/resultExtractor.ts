import { JSONPath } from "jsonpath-plus";
import type { Database } from "../db/db";
import type { ExtractConfig } from "./workflowTypes";

function replyText(payload: unknown): string {
  if (
    !payload ||
    typeof payload !== "object" ||
    ("isSidechain" in payload && payload.isSidechain) ||
    ("isMeta" in payload && payload.isMeta)
  )
    return "";
  const message = "message" in payload ? payload.message : payload;
  if (
    !message ||
    typeof message !== "object" ||
    !("content" in message) ||
    ("role" in message && message.role !== "assistant")
  )
    return "";
  const content = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
}

function extractValue(content: string, config: ExtractConfig): unknown {
  if (config.type !== "regex" && config.type !== "jsonpath")
    throw new Error(`Unknown extract type: ${config.type}`);
  if (!content) return null;
  if (config.type === "regex") {
    if (!config.pattern) throw new Error("pattern is required for regex extraction");
    const match = new RegExp(config.pattern).exec(content);
    if (!match) return null;
    if (match.length > 2) return match.slice(1);
    return match.length === 2 ? match[1] : match[0];
  }
  if (!config.path) throw new Error("path is required for jsonpath extraction");
  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch {
    throw new Error("The final assistant reply must contain a JSON value for JSONPath extraction.");
  }
  const matches: unknown = JSONPath({ path: config.path, json, wrap: true });
  if (!Array.isArray(matches)) throw new Error("Expected a list of JSONPath matches");
  return matches.length > 1 ? matches : (matches[0] ?? null);
}

export class ResultExtractor {
  constructor(private readonly db: Database) {}

  private lastReply(sessionId: string): string {
    // The transcript can still miss the last line when Stop arrives. Stop carries the reply.
    const [stop] = this.db.getEventsBySessionId(sessionId, {
      source: "hook",
      type: "Stop",
      order: "desc",
      limit: 1,
    });
    const final = (stop?.payload as { last_assistant_message?: unknown } | undefined)
      ?.last_assistant_message;
    if (typeof final === "string" && final.trim()) return final;

    const rows = this.db.db.query<{ type: string; payload_json: string }, [string]>(
      `SELECT type,payload_json FROM events
        WHERE session_id=? AND source='transcript' AND type IN ('assistant','AssistantMessage')
        ORDER BY id DESC`
    );
    // Older transcripts stored fragments of one answer as AssistantMessage events.
    const fragments: string[] = [];
    for (const row of rows.iterate(sessionId)) {
      const text = replyText(JSON.parse(row.payload_json));
      if (row.type === "AssistantMessage") fragments.push(text);
      else if (text.trim()) return text;
    }
    return fragments.reverse().join("");
  }

  extractAll(sessionId: string, fields: Record<string, ExtractConfig>): Record<string, unknown> {
    const reply = this.lastReply(sessionId);
    return Object.fromEntries(
      Object.entries(fields).map(([key, config]) => {
        const value = extractValue(reply, config);
        if (config.required && (value == null || (typeof value === "string" && !value.trim()))) {
          throw new Error(`The final reply is missing the required field "${key}".`);
        }
        return [key, value];
      })
    );
  }
}
