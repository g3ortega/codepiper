import type { Database } from "./db/db";
import type { SessionManager } from "./sessions/sessionManager";

export const SESSION_RETENTION_MS = 24 * 60 * 60 * 1000;
const MAX_SESSIONS_PER_PASS = 25;

interface CleanupOptions {
  db: Database;
  sessionManager: Pick<SessionManager, "listSessions">;
  hasPendingRequests: () => boolean;
  intervalMinutes: string | undefined;
}

function scheduleInterval(tick: () => void, intervalMs: number): () => void {
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

function cleanupBatch({ db, sessionManager }: CleanupOptions): number {
  const managedIds = sessionManager.listSessions().map((session) => session.id);

  // Apply the startup retention rule in one atomic, bounded statement. The
  // startup helper has no batch limit and does not know about live sessions.
  return db.db
    .query(
      `DELETE FROM sessions WHERE id IN (
        SELECT id FROM sessions
        WHERE status IN ('STOPPED', 'CRASHED') AND updated_at < ?
          AND id NOT IN (SELECT value FROM json_each(?))
          AND id NOT IN (
            SELECT step.session_id FROM workflow_steps AS step
            JOIN workflow_executions AS execution ON execution.id = step.execution_id
            WHERE execution.status IN ('pending', 'running') AND step.session_id IS NOT NULL
          )
        ORDER BY updated_at, id LIMIT ?
      )`
    )
    .run(Date.now() - SESSION_RETENTION_MS, JSON.stringify(managedIds), MAX_SESSIONS_PER_PASS)
    .changes;
}

export function startSessionCleanup(
  options: CleanupOptions,
  schedule = scheduleInterval
): () => void {
  const value = options.intervalMinutes?.trim();
  if (!value || value === "0") return () => undefined;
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
      const removed = cleanupBatch(options);
      if (removed > 0) console.log(`Periodic cleanup removed ${removed} old session(s)`);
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
