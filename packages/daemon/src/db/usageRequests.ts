import type { Database } from "bun:sqlite";
import { transcriptUsage } from "../sessions/transcriptUsage";
import { ensureColumns } from "./migrations";

// A transcript can contain several tool blocks for one reply, and forks replay
// old replies. Keep each event intact and count its most complete usage once.
export function prepareUsageRequests(db: Database) {
  db.transaction(() => {
    ensureColumns(db, "token_usage");
    indexSavedUsage(db);
    startCoverage(db);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_usage_message ON token_usage(message_id,total_tokens DESC,id) WHERE message_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_usage_time ON token_usage(COALESCE(reported_at,timestamp));
      CREATE VIEW IF NOT EXISTS usage_requests AS
        SELECT u.id,u.session_id,u.event_id,COALESCE(u.reported_at,u.timestamp) AS timestamp,
          u.model,u.prompt_tokens,u.completion_tokens,u.total_tokens,u.message_id,
          u.cache_creation_input_tokens,u.cache_write_hour_tokens,u.cache_read_input_tokens
        FROM token_usage u
        WHERE u.total_tokens>0 AND (u.message_id IS NULL OR u.id=(
          SELECT same.id FROM token_usage same WHERE same.message_id=u.message_id
          ORDER BY same.total_tokens DESC,same.id LIMIT 1
        ));
    `);
  })();
}

/**
 * Deleting a session deletes its usage. Remember only when the last deleted conversation ended,
 * and since when the tokens of subagents are counted, so that a report can say what it lacks.
 */
function startCoverage(db: Database) {
  const known = db.query("SELECT 1 FROM sqlite_master WHERE name='usage_coverage'").get();
  if (!known) {
    db.exec(`CREATE TABLE usage_coverage (
      id INTEGER PRIMARY KEY CHECK (id = 1), deleted_until INTEGER, subagents_since INTEGER
    )`);
    // An older build kept no date. Missing event IDs show that something was deleted before today.
    db.query(
      `INSERT INTO usage_coverage SELECT 1,
         CASE WHEN (SELECT seq FROM sqlite_sequence WHERE name='events')>(SELECT COUNT(*) FROM events)
           THEN $now END,
         CASE WHEN EXISTS (SELECT 1 FROM token_usage) THEN $now END`
    ).run({ $now: Date.now() });
  }
  db.exec(`CREATE TRIGGER IF NOT EXISTS usage_coverage_deleted BEFORE DELETE ON sessions BEGIN
    UPDATE usage_coverage SET deleted_until=MAX(COALESCE(deleted_until,0),COALESCE((
      SELECT ts FROM events WHERE session_id=OLD.id AND source='transcript' ORDER BY id DESC LIMIT 1
    ),0));
  END`);
}

/** The dates from which a report is complete, when they fall after its start. */
export function usageCoverage(db: Database, start: number) {
  const { deleted, subagents } = db
    .query<{ deleted: number | null; subagents: number | null }, []>(
      "SELECT deleted_until AS deleted, subagents_since AS subagents FROM usage_coverage"
    )
    .get() ?? { deleted: null, subagents: null };
  return {
    ...(deleted && deleted > start && { completeFrom: new Date(deleted).toISOString() }),
    ...(subagents && subagents > start && { subagentsFrom: new Date(subagents).toISOString() }),
  };
}

// An older build, also one that is used again after this one, stores usage without its message ID.
function indexSavedUsage(db: Database) {
  const rows = db.query<{ id: number; payload: string; writes: number }, []>(
    `SELECT u.id,e.payload_json AS payload,u.cache_creation_input_tokens AS writes
     FROM token_usage u JOIN events e ON u.event_id=e.id AND u.session_id=e.session_id
     WHERE u.message_id IS NULL AND u.reported_at IS NULL
       AND e.source='transcript' AND e.type='assistant' ORDER BY u.id`
  );
  const save = db.query(
    "UPDATE token_usage SET message_id=?, reported_at=?, cache_write_hour_tokens=? WHERE id=?"
  );
  for (const row of rows.iterate()) {
    let payload: unknown;
    try {
      payload = JSON.parse(row.payload);
    } catch {
      continue;
    }
    const usage = transcriptUsage(payload);
    if (!usage) continue;
    const hour =
      usage.cacheCreationInputTokens === row.writes ? usage.cacheWriteHourTokens : undefined;
    save.run(usage.messageId ?? null, usage.reportedAt?.getTime() ?? null, hour ?? null, row.id);
  }
}
