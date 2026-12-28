import type { Database } from "./db/db";
import { sessionRetention } from "./db/retention";
import type { SessionManager } from "./sessions/sessionManager";
import { transcriptUsage } from "./sessions/transcriptUsage";

const MAX_SESSIONS_PER_PASS = 25;

interface CleanupOptions {
  db: Database;
  sessionManager: Pick<SessionManager, "listSessions" | "forgetSessions">;
  hasPendingRequests: () => boolean;
  intervalMinutes: string | undefined;
  retentionMs: number;
}

function scheduleInterval(tick: () => void, intervalMs: number): () => void {
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

export function parseSessionRetentionMs(hours: string | undefined): number {
  return sessionRetention(hours).ms;
}

interface StoredEvent {
  id: number;
  session_id: string;
  ts: number;
  payload_json: string;
}

const INTERRUPTED = "The daemon stopped during this run.";

export function reconcileStartupHistory(db: Database, retentionMs: number, managedIds: string[]) {
  return db.db.transaction(() => {
    const cleaned = db.cleanupOldSessions(retentionMs, { managedIds });
    // Runs live in memory. One that was open when the daemon stopped can never continue.
    for (const table of ["workflow_steps", "workflow_executions"])
      db.db
        .query(`UPDATE ${table} SET status = 'failed', error_message = ?, completed_at = ?
          WHERE status IN ('pending', 'running')`)
        .run(INTERRUPTED, Date.now());
    const missing = db.db.query<StoredEvent, []>(`
      SELECT e.id, e.session_id, e.ts, e.payload_json FROM events e
      JOIN sessions s ON s.id = e.session_id
      WHERE e.source = 'transcript' AND e.type = 'assistant'
        AND e.id NOT IN (SELECT event_id FROM token_usage WHERE event_id IS NOT NULL)
      ORDER BY e.id
    `);
    let backfilled = 0;
    // Stream old payloads and attribute usage to the event, even after a long absence.
    for (const row of missing.iterate()) {
      let payload: unknown;
      try {
        payload = JSON.parse(row.payload_json);
      } catch {
        continue;
      }
      const usage = transcriptUsage(payload);
      const timestamp = new Date(row.ts);
      if (!(usage && Number.isFinite(timestamp.getTime()))) continue;
      db.insertTokenUsage({ sessionId: row.session_id, eventId: row.id, timestamp, ...usage });
      backfilled++;
    }
    return { cleaned, backfilled };
  })();
}

export function startSessionCleanup(
  options: CleanupOptions,
  schedule = scheduleInterval
): () => void {
  const value = options.intervalMinutes?.trim();
  if (!value || value === "0") return () => undefined;
  if (options.retentionMs === 0) {
    console.warn(
      "CODEPIPER_CLEANUP_INTERVAL_MINUTES has no effect until CODEPIPER_RETENTION_HOURS sets an age."
    );
    return () => undefined;
  }
  const minutes = Number(value);
  if (!/^\d+$/.test(value) || minutes < 1 || minutes > 1440) {
    console.warn(
      "Invalid CODEPIPER_CLEANUP_INTERVAL_MINUTES. Use 1 to 1440. Periodic cleanup disabled."
    );
    return () => undefined;
  }

  let stopped = false;
  const cancel = schedule(() => {
    if (stopped) return;
    try {
      // A resume or recovery can await a provider while the old row still
      // looks stopped. Keep the idle check and the write synchronous.
      if (options.hasPendingRequests()) return;
      const removed = options.db.cleanupOldSessions(options.retentionMs, {
        managedIds: options.sessionManager.listSessions().map((session) => session.id),
        limit: MAX_SESSIONS_PER_PASS,
      });
      if (removed.length === 0) return;
      options.sessionManager.forgetSessions(removed);
      console.log(`Periodic cleanup removed ${removed.length} old session(s)`);
    } catch {
      console.warn("Periodic session cleanup failed. Will retry at the next interval.");
    }
  }, minutes * 60_000);

  return () => {
    if (stopped) return;
    stopped = true;
    cancel();
  };
}
