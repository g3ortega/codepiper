import { realpathSync } from "node:fs";
import { dirname, sep } from "node:path";
import type { SessionHandle } from "../../../core";
import type { Database } from "../db/db";
import { transcriptUsage } from "./transcriptUsage";

/** A subagent has a transcript of its own. Count its tokens without copying its messages. */
export async function countSubagentUsage(
  db: Database,
  session: SessionHandle,
  eventId: number,
  transcript: unknown
) {
  if (typeof transcript !== "string" || !session.transcriptPath) return;
  const file = realpathSync(transcript);
  if (!file.startsWith(realpathSync(dirname(session.transcriptPath)) + sep)) return;

  // One reply can cover several lines, and its count grows.
  const replies = new Map<string, NonNullable<ReturnType<typeof transcriptUsage>>>();
  for (const line of (await Bun.file(file).text()).split("\n")) {
    if (!line.includes('"usage"')) continue;
    let payload: unknown;
    try {
      payload = JSON.parse(line);
    } catch {
      continue;
    }
    const usage = transcriptUsage(payload);
    if (!usage?.messageId) continue;
    if (usage.totalTokens > (replies.get(usage.messageId)?.totalTokens ?? 0))
      replies.set(usage.messageId, usage);
  }

  // A subagent that goes on later stops again, with the same file.
  const counted = db.db.query("SELECT 1 FROM token_usage WHERE message_id=? AND total_tokens>=?");
  db.db.transaction(() => {
    for (const usage of replies.values())
      if (!counted.get(usage.messageId ?? null, usage.totalTokens))
        db.insertTokenUsage({
          sessionId: session.id,
          eventId,
          timestamp: usage.reportedAt ?? new Date(),
          ...usage,
        });
  })();
}
