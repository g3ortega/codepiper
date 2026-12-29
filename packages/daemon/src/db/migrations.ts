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
  workflows: {
    source_text: "TEXT",
    source_format: "TEXT",
    revision: "INTEGER NOT NULL DEFAULT 1",
  },
  workflow_executions: {
    definition_json: "TEXT",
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
