import type { SessionStatus } from "@codepiper/core";
import type { Database } from "../db/db";
import type { SessionManager } from "./sessionManager";
import {
  listTmuxSessionNames,
  TmuxSessionMissingError,
  TmuxUnavailableError,
} from "./tmuxSessionProbe";

export const ACTIVE_SESSION_STATUSES: readonly SessionStatus[] = [
  "STARTING",
  "RUNNING",
  "NEEDS_INPUT",
  "NEEDS_PERMISSION",
];

export function listActiveDbSessions(db: Database) {
  return ACTIVE_SESSION_STATUSES.flatMap((status) => db.listSessions({ status }));
}

export async function reconcileSessions(
  db: Database,
  manager: SessionManager,
  tmuxNames?: string[]
) {
  const orphaned = tmuxNames
    ? new Set(tmuxNames.filter((name) => name.startsWith("codepiper-")))
    : await listTmuxSessionNames();
  if (!orphaned) {
    console.warn(
      "Could not list tmux sessions. Kept saved statuses and will retry on session access."
    );
    return { adopted: 0, stopped: 0, orphaned: new Set<string>() };
  }
  let stopped = 0;
  let adopted = 0;
  let tmuxUnavailable = false;
  for (const session of listActiveDbSessions(db)) {
    // A matched terminal belongs to a known session even if adoption fails.
    if (orphaned.delete(`codepiper-${session.id}`)) {
      if (tmuxUnavailable) continue;
      try {
        await manager.adoptSession(session.id);
        adopted++;
      } catch (err) {
        if (err instanceof TmuxUnavailableError) {
          tmuxUnavailable = true;
          console.warn("Could not verify listed tmux sessions. Will retry on session access.");
        } else if (err instanceof TmuxSessionMissingError) {
          // The terminal disappeared between the inventory and the exact check.
          if (db.getSession(session.id)?.status === "STOPPED") stopped++;
        } else {
          console.warn(`Failed to adopt session ${session.id}:`, err);
        }
      }
      continue;
    }
    db.updateSession(session.id, { status: "STOPPED" });
    stopped++;
  }
  return { adopted, stopped, orphaned };
}
