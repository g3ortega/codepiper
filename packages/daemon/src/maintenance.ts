import type { Database } from "./db/db";
import type { SessionManager } from "./sessions/sessionManager";

const HOUR_MS = 60 * 60 * 1000;
export const SESSION_RETENTION_MS = 24 * HOUR_MS;
const MAX_SESSIONS_PER_PASS = 25;

interface CleanupOptions {
  db: Database;
  sessionManager: Pick<SessionManager, "listSessions">;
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
  if (hours === undefined) return SESSION_RETENTION_MS;
  const value = hours.trim();
  const ms = Number(value) * HOUR_MS;
  if (/^\d+$/.test(value) && Number.isSafeInteger(ms)) return ms;
  console.warn(
    "Invalid CODEPIPER_RETENTION_HOURS. Use a whole number of hours or 0. Automatic session cleanup disabled."
  );
  return 0;
}

export function startSessionCleanup(
  options: CleanupOptions,
  schedule = scheduleInterval
): () => void {
  if (options.retentionMs === 0) return () => undefined;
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
      const removed = options.db.cleanupOldSessions(options.retentionMs, {
        managedIds: options.sessionManager.listSessions().map((session) => session.id),
        limit: MAX_SESSIONS_PER_PASS,
      });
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
