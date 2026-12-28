import type { Database } from "bun:sqlite";

export const HOUR_MS = 3_600_000;

export function sessionRetention(hours: string | undefined) {
  if (hours === undefined) return { source: "default", ms: 0 } as const;
  const value = hours.trim();
  const ms = Number(value) * HOUR_MS;
  if (/^\d+$/.test(value) && Number.isSafeInteger(ms))
    return { source: "environment", ms } as const;
  console.warn(
    "Invalid CODEPIPER_RETENTION_HOURS. Use a whole number of hours or 0. Automatic session cleanup disabled."
  );
  return { source: "invalid", ms: 0 } as const;
}

const oldSessions = `status IN ('STOPPED', 'CRASHED') AND updated_at < $cutoff`;
const workflowSessions = `SELECT step.session_id FROM workflow_steps AS step
  JOIN workflow_executions AS execution ON execution.id = step.execution_id
  WHERE execution.status IN ('pending', 'running') AND step.session_id IS NOT NULL`;

/** True while an unfinished workflow still points at the session. */
export function inActiveWorkflow(db: Database, id: string) {
  return db.query(`SELECT 1 WHERE $id IN (${workflowSessions})`).get({ $id: id }) !== null;
}

// Startup, periodic cleanup and the offline preview must select the same rows.
const expiredCandidates = `SELECT id FROM sessions
  WHERE ${oldSessions}
    AND id NOT IN (SELECT value FROM json_each($managed))
    AND id NOT IN (${workflowSessions})`;
export const expiredSessionIds = `${expiredCandidates}
    AND id NOT IN (SELECT session_id FROM session_keeps)`;

export const abandonedLaunchIds = `SELECT l.launch_id FROM session_launches l
  WHERE l.updated_at < $cutoff
    AND l.session_id NOT IN (SELECT value FROM json_each($managed))
    AND NOT EXISTS (SELECT 1 FROM sessions WHERE id = l.session_id)`;

export const abandonedSlotIds = `SELECT p.id FROM parallel_slots p
  WHERE p.updated_at < $cutoff
    AND p.id NOT IN (SELECT value FROM json_each($managed))
    AND NOT EXISTS (SELECT 1 FROM sessions WHERE id = p.id)`;

interface Counts {
  totalSessions: number;
  protectedByWorkflow: number;
  sessions: number;
  events: number;
  transcriptEntries: number;
  singleLaunches: number;
  parallelSlots: number;
}

export function previewRetention(db: Database, cutoff: number | null): Counts {
  return db.transaction(() => {
    // Older releases have session history but no launch or worktree tables.
    const tables = new Set(
      db
        .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => row.name)
    );
    const launches = tables.has("session_launches")
      ? `(SELECT count(*) FROM (${abandonedLaunchIds})) +
         (SELECT count(*) FROM session_launches WHERE session_id IN removed)`
      : "0";
    const slots = tables.has("parallel_slots")
      ? `(SELECT count(*) FROM (${abandonedSlotIds})) +
         (SELECT count(*) FROM parallel_slots WHERE id IN removed)`
      : "0";

    // Session deletion triggers also clear linked reservations, whatever their age.
    const result = db
      .query<Counts, { $cutoff: number | null; $managed: string }>(
        `WITH removed AS (${tables.has("session_keeps") ? expiredSessionIds : expiredCandidates})
        SELECT (SELECT count(*) FROM sessions) AS totalSessions,
          (SELECT count(*) FROM sessions WHERE ${oldSessions} AND id IN (${workflowSessions})) AS protectedByWorkflow,
          (SELECT count(*) FROM removed) AS sessions,
          (SELECT count(*) FROM events WHERE session_id IN removed) AS events,
          (SELECT count(*) FROM transcript_content WHERE session_id IN removed) AS transcriptEntries,
          ${launches} AS singleLaunches,
          ${slots} AS parallelSlots`
      )
      .get({ $cutoff: cutoff, $managed: "[]" });
    if (!result) throw new Error("Could not count session history.");
    return result;
  })();
}
