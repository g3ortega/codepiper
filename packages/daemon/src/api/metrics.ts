import type { SessionStatus } from "@codepiper/core";
import type { Database } from "../db/db";
import type { WorkflowExecutionStatus } from "../db/workflowDb";

const SESSION_STATUSES = [
  "STARTING",
  "RUNNING",
  "NEEDS_INPUT",
  "NEEDS_PERMISSION",
  "STOPPED",
  "CRASHED",
] satisfies SessionStatus[];
const WORKFLOW_STATUSES = [
  "pending",
  "running",
  "completed",
  "failed",
  "cancelled",
] satisfies WorkflowExecutionStatus[];

interface StatusCount {
  status: string;
  count: number;
}

function statusGauges(
  name: string,
  help: string,
  statuses: string[],
  rows: StatusCount[]
): string[] {
  // Only the fixed vocabulary can become a label. Include empty buckets so
  // that a disappearing status reports zero on the next scrape.
  const counts = new Map(statuses.map((status) => [status, 0]));
  counts.set("other", 0);
  for (const row of rows) {
    const label = counts.has(row.status) ? row.status : "other";
    counts.set(label, (counts.get(label) ?? 0) + row.count);
  }

  return [
    `# HELP ${name} ${help}`,
    `# TYPE ${name} gauge`,
    ...Array.from(counts, ([status, count]) => `${name}{status="${status}"} ${count}`),
  ];
}

export function renderMetrics(db: Database): string {
  const sessions = db.db
    .query<StatusCount, []>("SELECT status, COUNT(*) AS count FROM sessions GROUP BY status")
    .all();
  const executions = db.db
    .query<StatusCount, []>(
      "SELECT status, COUNT(*) AS count FROM workflow_executions GROUP BY status"
    )
    .all();

  return [
    "# HELP codepiper_process_uptime_seconds Time since the daemon process started in seconds.",
    "# TYPE codepiper_process_uptime_seconds gauge",
    `codepiper_process_uptime_seconds ${process.uptime()}`,
    "# HELP codepiper_process_resident_memory_bytes Resident memory of the daemon process in bytes.",
    "# TYPE codepiper_process_resident_memory_bytes gauge",
    `codepiper_process_resident_memory_bytes ${process.memoryUsage().rss}`,
    ...statusGauges("codepiper_sessions", "Stored sessions by status.", SESSION_STATUSES, sessions),
    ...statusGauges(
      "codepiper_workflow_executions",
      "Stored workflow executions by status.",
      WORKFLOW_STATUSES,
      executions
    ),
    "",
  ].join("\n");
}
