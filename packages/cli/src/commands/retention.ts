import { constants, Database } from "bun:sqlite";
import { statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { daemonDatabasePath } from "../../../core/src/daemonOptions";
import { HOUR_MS, previewRetention, sessionRetention } from "../../../daemon/src/db/retention";

const empty = {
  totalSessions: 0,
  protectedByWorkflow: 0,
  sessions: 0,
  events: 0,
  singleLaunches: 0,
  parallelSlots: 0,
};

function openHistory(path: string): Database {
  const db = new Database(path, { readonly: true });
  try {
    db.run("PRAGMA busy_timeout = 2000");
    db.query("SELECT 1 FROM sqlite_master LIMIT 1").get();
    return db;
  } catch (error) {
    db.close();
    if ((error as { code?: string }).code !== "SQLITE_CANTOPEN") throw error;
    // A restored copy has no WAL files, and a read-only connection cannot create them.
    // Without them no daemon has the file open, so reading it as fixed is safe.
    return new Database(
      `${pathToFileURL(path).href}?immutable=1`,
      constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI
    );
  }
}

function inspectHistory(path: string, cutoff: number | null) {
  if (path === ":memory:") return { database: "memory", ...empty };
  try {
    const stats = statSync(path, { throwIfNoEntry: false });
    if (!stats) return { database: "missing", ...empty };
    if (!stats.isFile()) throw new Error("Expected a database file.");
    if (stats.size === 0) return { database: "empty", ...empty };

    const db = openHistory(path);
    try {
      return { database: "existing", ...previewRetention(db, cutoff) };
    } finally {
      db.close();
    }
  } catch (error) {
    if ((error as { code?: string }).code?.startsWith("SQLITE_BUSY")) {
      throw new Error("CodePiper history is in use. Try again in a moment. No cleanup ran.");
    }
    throw new Error(
      "Could not read CodePiper history. Check CODEPIPER_DB_PATH, read access and the database format. No cleanup ran."
    );
  }
}

export function runRetentionCommand(args: string[]) {
  if (args.length > 1 || (args.length && args[0] !== "--json")) {
    throw new Error("Usage: codepiper retention [--json]. This command only previews cleanup.");
  }

  const policy = sessionRetention(process.env.CODEPIPER_RETENTION_HOURS);
  const now = Date.now();
  const { database, totalSessions, protectedByWorkflow, ...wouldRemove } = inspectHistory(
    daemonDatabasePath(),
    policy.ms === 0 ? null : now - policy.ms
  );
  const databaseSource = process.env.CODEPIPER_DB_PATH ? "CODEPIPER_DB_PATH" : "default";
  const retentionHours = policy.ms / HOUR_MS;
  if (args[0] === "--json") {
    console.log(
      JSON.stringify({
        checkedAt: new Date(now).toISOString(),
        database,
        databaseSource,
        retentionHours,
        policySource: policy.source,
        totalSessions,
        protectedByWorkflow,
        wouldRemove,
      })
    );
    return;
  }

  console.log("Startup preview · read only");
  console.log(
    databaseSource === "default" ? "Using the default local database." : "Using CODEPIPER_DB_PATH."
  );
  if (database !== "existing") {
    console.log(
      database === "memory"
        ? "An in-memory database starts empty."
        : "No saved history here. Check CODEPIPER_DB_PATH if you expected a database."
    );
    return;
  }
  const sessions = totalSessions === 1 ? "session" : "sessions";
  if (!policy.ms) {
    console.log(`Automatic cleanup is off. Startup would keep ${totalSessions} saved ${sessions}.`);
    return;
  }
  console.log(
    `Starting now would remove ${wouldRemove.sessions} of ${totalSessions} saved ${sessions}.`
  );
  console.log(
    `Stopped or crashed over ${retentionHours} ${retentionHours === 1 ? "hour" : "hours"} ago (${policy.source})`
  );
  console.log(`  Events                     ${wouldRemove.events}`);
  console.log(`  Single launch records      ${wouldRemove.singleLaunches}`);
  console.log(`  Parallel slots             ${wouldRemove.parallelSlots}`);
  console.log(`Older sessions protected by unfinished workflows: ${protectedByWorkflow}`);
  if (protectedByWorkflow > 0) {
    console.log("Startup skips these sessions, then marks interrupted workflows as failed.");
    console.log(
      "A later cleanup can delete them. To keep one, start with cleanup off and run codepiper keep <session-id>."
    );
  }
  console.log("To keep everything, start the daemon without CODEPIPER_RETENTION_HOURS.");
}
