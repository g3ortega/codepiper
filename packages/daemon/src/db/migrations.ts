import type { Database as BunDatabase } from "bun:sqlite";

const columns = {
  daemon_settings: {
    default_policy_action: "TEXT NOT NULL DEFAULT 'ask'",
    forward_ssh_auth_sock: "INTEGER NOT NULL DEFAULT 1",
    codex_host_access_profile_enabled: "INTEGER NOT NULL DEFAULT 0",
    terminal_ws_pty_paste_enabled: "INTEGER NOT NULL DEFAULT 1",
    terminal_latency_probes_enabled: "INTEGER NOT NULL DEFAULT 1",
    terminal_diagnostics_panel_enabled: "INTEGER NOT NULL DEFAULT 0",
    terminal_ws_pty_paste_canary_percent: "INTEGER NOT NULL DEFAULT 100",
    terminal_latency_probes_canary_percent: "INTEGER NOT NULL DEFAULT 100",
    terminal_diagnostics_panel_canary_percent: "INTEGER NOT NULL DEFAULT 0",
    notifications_enabled: "INTEGER NOT NULL DEFAULT 0",
    system_notifications_enabled: "INTEGER NOT NULL DEFAULT 0",
    notification_sounds_enabled: "INTEGER NOT NULL DEFAULT 1",
    notification_event_defaults_json: "TEXT NOT NULL DEFAULT '{}'",
    notification_sound_map_json: "TEXT NOT NULL DEFAULT '{}'",
  },
  auth_config: {
    mfa_setup_pending: "INTEGER NOT NULL DEFAULT 0",
    onboarding_token_hash: "TEXT",
    onboarding_token_expires_at: "INTEGER",
  },
  token_usage: {
    message_id: "TEXT",
    reported_at: "INTEGER",
    cache_write_hour_tokens: "INTEGER",
  },
} as const;

// Both identifiers and definitions come from the fixed list above.
export function ensureColumns(db: BunDatabase, table: keyof typeof columns) {
  const existing = new Set(
    db
      .query<{ name: string }, [string]>("SELECT name FROM pragma_table_info(?)")
      .all(table)
      .map(({ name }) => name)
  );
  let changed = false;
  for (const [name, definition] of Object.entries(columns[table])) {
    if (existing.has(name)) continue;
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
    changed = true;
  }
  return changed;
}

/**
 * Migration definition
 */
export interface Migration {
  version: number;
  name: string;
  up: (db: BunDatabase) => void;
  down?: (db: BunDatabase) => void;
}

/**
 * Migration manager for schema versioning
 */
export class MigrationManager {
  private db: BunDatabase;
  private migrations: Migration[];

  constructor(db: BunDatabase) {
    this.db = db;
    this.migrations = [];
    this.initMigrationsTable();
  }

  /**
   * Create migrations tracking table if it doesn't exist
   */
  private initMigrationsTable(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      )
    `);
  }

  register(migration: Migration): void {
    this.migrations.push(migration);
    // Keep migrations sorted by version
    this.migrations.sort((a, b) => a.version - b.version);
  }

  getCurrentVersion(): number {
    const stmt = this.db.prepare("SELECT MAX(version) as version FROM schema_migrations");
    const result = stmt.get() as { version: number | null };
    return result.version ?? 0;
  }

  getAppliedMigrations(): number[] {
    const stmt = this.db.prepare("SELECT version FROM schema_migrations ORDER BY version");
    const rows = stmt.all() as { version: number }[];
    return rows.map((row) => row.version);
  }

  /**
   * Apply pending migrations
   */
  migrate(): void {
    const currentVersion = this.getCurrentVersion();
    const pendingMigrations = this.migrations.filter((m) => m.version > currentVersion);

    if (pendingMigrations.length === 0) {
      return;
    }

    for (const migration of pendingMigrations) {
      console.log(`Applying migration ${migration.version}: ${migration.name}`);

      try {
        migration.up(this.db);

        // Record migration
        const stmt = this.db.prepare(
          "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)"
        );
        stmt.run(migration.version, migration.name, Date.now());

        console.log(`Migration ${migration.version} applied successfully`);
      } catch (error) {
        console.error(`Migration ${migration.version} failed:`, error);
        throw error;
      }
    }
  }

  /**
   * Rollback migrations to a specific version
   */
  rollback(targetVersion: number): void {
    const currentVersion = this.getCurrentVersion();

    if (targetVersion >= currentVersion) {
      return;
    }

    const migrationsToRollback = this.migrations
      .filter((m) => m.version > targetVersion && m.version <= currentVersion)
      .reverse(); // Rollback in reverse order

    for (const migration of migrationsToRollback) {
      if (!migration.down) {
        throw new Error(
          `Migration ${migration.version} (${migration.name}) does not support rollback`
        );
      }

      console.log(`Rolling back migration ${migration.version}: ${migration.name}`);

      try {
        migration.down(this.db);

        // Remove migration record
        const stmt = this.db.prepare("DELETE FROM schema_migrations WHERE version = ?");
        stmt.run(migration.version);

        console.log(`Migration ${migration.version} rolled back successfully`);
      } catch (error) {
        console.error(`Rollback of migration ${migration.version} failed:`, error);
        throw error;
      }
    }
  }

  /**
   * Reset database to initial state (rollback all migrations)
   */
  reset(): void {
    this.rollback(0);
  }
}

/**
 * Example migration definitions
 *
 * Note: The initial schema is loaded via schema.sql, so migrations
 * are primarily for future schema changes after initial deployment.
 */

/**
 * Example: Add index for session timestamps
 */
export const migration001: Migration = {
  version: 1,
  name: "add_session_timestamp_index",
  up: (db) => {
    db.run(`
      CREATE INDEX IF NOT EXISTS idx_sessions_created_at
      ON sessions(created_at DESC)
    `);
  },
  down: (db) => {
    db.run("DROP INDEX IF EXISTS idx_sessions_created_at");
  },
};

/**
 * Example: Add index for event timestamps
 */
export const migration002: Migration = {
  version: 2,
  name: "add_event_timestamp_index",
  up: (db) => {
    db.run(`
      CREATE INDEX IF NOT EXISTS idx_events_ts
      ON events(ts DESC)
    `);
  },
  down: (db) => {
    db.run("DROP INDEX IF EXISTS idx_events_ts");
  },
};
