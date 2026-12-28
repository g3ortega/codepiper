import type { Database } from "bun:sqlite";
import type { SessionLaunch } from "@codepiper/core/src/sessionLaunch";

interface LaunchRow {
  session_id: string;
  registered: number;
  failed: number;
}

export class SessionLaunches {
  private readonly active = new Set<string>();

  constructor(private readonly db: Database) {}

  reserve(launchId: string, sessionId: string): boolean {
    const { changes } = this.db
      .query(
        `INSERT INTO session_launches (launch_id, session_id, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (launch_id) DO NOTHING`
      )
      .run(launchId, sessionId, Date.now());
    if (!changes) return false;
    this.active.add(sessionId);
    return true;
  }

  finish(sessionId: string, failed: boolean) {
    this.active.delete(sessionId);
    if (failed) {
      this.db
        .query(
          `UPDATE session_launches SET failed = 1, updated_at = ? WHERE session_id = ?
           AND NOT EXISTS (SELECT 1 FROM sessions WHERE id = session_launches.session_id)`
        )
        .run(Date.now(), sessionId);
    }
  }

  get(launchId: string): SessionLaunch | undefined {
    // Registration can commit just before a crash, without a finish callback.
    const row = this.db
      .query<LaunchRow, [string]>(
        `SELECT l.session_id, l.failed, s.id IS NOT NULL AS registered
         FROM session_launches l LEFT JOIN sessions s ON s.id = l.session_id
         WHERE l.launch_id = ?`
      )
      .get(launchId);
    if (!row) return;
    if (row.registered) return { launchId, state: "registered", sessionId: row.session_id };
    if (row.failed) return { launchId, state: "failed" };
    return { launchId, state: this.active.has(row.session_id) ? "starting" : "interrupted" };
  }

  cleanup(cutoff: number, limit: number) {
    this.db
      .query(
        `DELETE FROM session_launches WHERE launch_id IN (
           SELECT l.launch_id FROM session_launches l
           WHERE l.updated_at < ?
             AND l.session_id NOT IN (SELECT value FROM json_each(?))
             AND NOT EXISTS (SELECT 1 FROM sessions WHERE id = l.session_id)
           ORDER BY l.updated_at LIMIT ?
         )`
      )
      .run(cutoff, JSON.stringify([...this.active]), limit);
  }
}
