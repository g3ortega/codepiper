import type { Database } from "bun:sqlite";
import type { ParallelRun } from "../../../core/src/parallel";
import { abandonedSlotIds } from "./retention";

interface PlannedRun extends ParallelRun {
  repoRoot: string;
  launchId?: string;
}

interface StoredRun extends PlannedRun {
  attempts: { index: number; id: string; state: "starting" | "failed" | "interrupted" }[];
}

interface SlotRow {
  run_id: string;
  launch_id: string | null;
  repo_root: string;
  label: string;
  base_commit: string;
  providers_json: string;
  models_json: string | null;
  created_at: string;
  position: number;
  id: string;
  failed: number;
}

export class ParallelHistory {
  // A new daemon has no outstanding launches. A pending reservation without
  // a session is therefore interrupted, even if no callbacks ran before exit.
  private readonly active = new Set<string>();

  constructor(private readonly db: Database) {}

  runIdForLaunch(launchId: string) {
    return this.db
      .query<{ run_id: string }, [string]>(
        "SELECT run_id FROM parallel_launch_ids WHERE launch_id = ?"
      )
      .get(launchId)?.run_id;
  }

  reserve(run: PlannedRun, ids: string[]) {
    if (ids.length !== run.providers.length) throw new Error("Incomplete parallel plan");
    this.db.transaction(() => {
      this.db
        .query(
          `INSERT INTO parallel_runs (id, repo_root, base_commit, label, providers_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          run.id,
          run.repoRoot,
          run.baseCommit,
          run.label,
          JSON.stringify(run.providers),
          run.createdAt
        );
      if (run.models) {
        this.db
          .query("INSERT INTO parallel_models (run_id, models_json) VALUES (?, ?)")
          .run(run.id, JSON.stringify(run.models));
      }
      if (run.launchId !== undefined) {
        this.db
          .query("INSERT INTO parallel_launch_ids (launch_id, run_id) VALUES (?, ?)")
          .run(run.launchId, run.id);
      }
      const insert = this.db.query(
        "INSERT INTO parallel_slots (run_id, position, id, updated_at) VALUES (?, ?, ?, ?)"
      );
      const now = Date.now();
      for (const [index, id] of ids.entries()) insert.run(run.id, index, id, now);
    })();
    for (const id of ids) this.active.add(id);
  }

  finish(id: string, failed: boolean) {
    this.active.delete(id);
    if (failed) {
      this.db
        .query("UPDATE parallel_slots SET failed = 1, updated_at = ? WHERE id = ?")
        .run(Date.now(), id);
    }
  }

  list(id?: string): StoredRun[] {
    const sql = `SELECT s.run_id, l.launch_id, s.position, s.id, s.failed, r.repo_root, r.label,
                        r.base_commit, r.providers_json, m.models_json, r.created_at
                   FROM parallel_slots s JOIN parallel_runs r ON r.id = s.run_id
                   LEFT JOIN parallel_models m ON m.run_id = r.id
                   LEFT JOIN parallel_launch_ids l ON l.run_id = r.id`;
    const rows =
      id === undefined
        ? this.db.query<SlotRow, []>(sql).all()
        : this.db.query<SlotRow, [string]>(`${sql} WHERE s.run_id = ?`).all(id);
    const runs = new Map<string, StoredRun>();
    for (const row of rows) {
      let run = runs.get(row.run_id);
      if (!run) {
        run = {
          id: row.run_id,
          ...(row.launch_id && { launchId: row.launch_id }),
          repoRoot: row.repo_root,
          label: row.label,
          baseCommit: row.base_commit,
          providers: JSON.parse(row.providers_json),
          ...(row.models_json && { models: JSON.parse(row.models_json) }),
          createdAt: row.created_at,
          attempts: [],
        };
        runs.set(run.id, run);
      }
      run.attempts.push({
        index: row.position,
        id: row.id,
        state: row.failed ? "failed" : this.active.has(row.id) ? "starting" : "interrupted",
      });
    }
    return [...runs.values()];
  }

  cleanup(cutoff: number, limit: number) {
    // Session-backed positions follow their session, including workflow
    // protections. Only failed and abandoned attempts need a separate clock.
    this.db
      .query(
        `DELETE FROM parallel_slots WHERE id IN (
          ${abandonedSlotIds} ORDER BY p.updated_at LIMIT $limit
        )`
      )
      .run({ $cutoff: cutoff, $managed: JSON.stringify([...this.active]), $limit: limit });
  }
}
