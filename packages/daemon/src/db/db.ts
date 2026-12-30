import { Database as BunDatabase, type SQLQueryBindings } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isRecord, type ProviderId, type SessionHandle, type SessionStatus } from "../../../core";
import { normalizeSessionTags } from "../../../core/src/sessionLibrary";
import { ensureColumns } from "./migrations";
import { ParallelHistory } from "./parallelHistory";
import { expiredSessionIds } from "./retention";
import { SessionLaunches } from "./sessionLaunches";
import { prepareUsageRequests } from "./usageRequests";

export type EventSource = "pty" | "hook" | "transcript" | "statusline";

export interface EventRecord {
  id: number;
  sessionId: string;
  timestamp: Date;
  source: EventSource;
  type: string;
  payload: unknown;
}

export interface SessionNotificationRecord {
  id: number;
  sessionId: string;
  provider: string;
  eventType: string;
  sourceEventId: number | null;
  title: string;
  body: string | null;
  payload: Record<string, unknown>;
  createdAt: Date;
  readAt: Date | null;
  readSource: string | null;
}

export interface InsertSessionNotificationParams {
  sessionId: string;
  provider: string;
  eventType: string;
  sourceEventId?: number;
  title: string;
  body?: string;
  payload: Record<string, unknown>;
  createdAt?: Date;
  readAt?: Date;
  readSource?: string;
}

export interface InsertSessionNotificationResult {
  id: number;
  inserted: boolean;
}

export interface ListSessionNotificationsOptions {
  sessionId?: string;
  eventType?: string;
  unreadOnly?: boolean;
  before?: number;
  limit?: number;
}

export interface MarkSessionNotificationsReadOptions {
  sessionId?: string;
  readSource?: string;
  readAt?: Date;
}

export interface SessionNotificationCounts {
  totalUnread: number;
  bySession: Record<string, number>;
}

export interface SessionNotificationPrefsRecord {
  sessionId: string;
  enabled: boolean | null;
  updatedAt: Date;
}

export interface PushSubscriptionRecord {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  expirationTime: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpsertPushSubscriptionParams {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  expirationTime?: number | null;
}

export interface CreateSessionParams {
  id: string;
  provider: ProviderId;
  cwd: string;
  status: SessionStatus;
  createdAt?: Date;
  pid?: number;
  ptyRows?: number;
  ptyCols?: number;
  transcriptPath?: string;
  metadata?: Record<string, unknown>;
}

export interface UpdateSessionParams {
  status?: SessionStatus;
  pid?: number;
  ptyRows?: number;
  ptyCols?: number;
  transcriptPath?: string;
  metadata?: Record<string, unknown>;
}

export interface ListSessionsOptions {
  parallel?: string | true;
  status?: SessionStatus;
  provider?: ProviderId;
}

export interface InsertEventParams {
  sessionId: string;
  source: EventSource;
  type: string;
  payload: unknown;
  timestamp?: Date;
}

export interface GetEventsOptions {
  since?: number;
  before?: number;
  limit?: number;
  type?: string;
  source?: EventSource;
  order?: "asc" | "desc";
}

export interface TranscriptOffset {
  byteOffset: number;
  lastLineHash: string | null;
}

export interface PolicyRecord {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  priority: number;
  sessionId?: string;
  rules: PolicyRule[];
  createdAt: Date;
  updatedAt: Date;
}

export interface PolicyRule {
  id: string;
  action: "allow" | "deny" | "ask";
  tool?: string | string[];
  args?: Record<string, string | string[]>;
  cwd?: string | string[];
  session?: string | string[];
  reason?: string;
}

export interface CreatePolicyParams {
  id: string;
  name: string;
  description?: string;
  enabled?: boolean;
  priority?: number;
  sessionId?: string;
  rules: PolicyRule[];
}

export interface UpdatePolicyParams {
  name?: string;
  description?: string;
  enabled?: boolean;
  priority?: number;
  rules?: PolicyRule[];
}

export interface ListPoliciesOptions {
  sessionId?: string;
  enabled?: boolean;
}

/**
 * Policy decision record (audit log)
 */
export interface PolicyDecisionRecord {
  id: number;
  sessionId: string;
  eventId?: number;
  policyId?: string;
  toolName: string;
  args?: Record<string, unknown>;
  decision: "allow" | "deny" | "ask";
  reason?: string;
  timestamp: Date;
}

export interface InsertPolicyDecisionParams {
  sessionId: string;
  eventId?: number;
  policyId?: string;
  toolName: string;
  args?: Record<string, unknown>;
  decision: "allow" | "deny" | "ask";
  reason?: string;
  timestamp?: Date;
}

export interface GetPolicyDecisionsOptions {
  since?: number;
  limit?: number;
  decision?: "allow" | "deny" | "ask";
}

export interface PolicySetRecord {
  id: string;
  name: string;
  description?: string;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Policy set summary (with counts from joins)
 */
export interface PolicySetSummary {
  id: string;
  name: string;
  description?: string;
  isDefault: boolean;
  policyCount: number;
  sessionCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreatePolicySetParams {
  id: string;
  name: string;
  description?: string;
  isDefault?: boolean;
  policyIds?: string[];
}

export interface UpdatePolicySetParams {
  name?: string;
  description?: string;
  isDefault?: boolean;
}

export interface InsertTokenUsageParams {
  messageId?: string;
  reportedAt?: Date;
  cacheWriteHourTokens?: number;
  sessionId: string;
  eventId?: number;
  timestamp?: Date;
  model: string;
  promptTokens: number;
  completionTokens: number;
  cacheCreationInputTokens?: number;
  cacheReadInputTokens?: number;
  totalTokens: number;
}

export interface WorkspaceRecord {
  id: string;
  name: string;
  path: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateWorkspaceParams {
  id: string;
  name: string;
  path: string;
}

export interface UpdateWorkspaceParams {
  name?: string;
  path?: string;
}

/**
 * Env set record (with masked values)
 */
export interface EnvSetRecord {
  id: string;
  name: string;
  description?: string;
  maskedVars: Record<string, string>;
  varCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateEnvSetParams {
  id: string;
  name: string;
  description?: string;
  vars: Record<string, string>;
}

export interface UpdateEnvSetParams {
  name?: string;
  description?: string;
  vars?: Record<string, string>;
}

export interface AuthConfigRecord {
  passwordHash: string;
  totpSecretEncrypted: string | null;
  totpEnabled: boolean;
  mfaSetupPending: boolean;
  onboardingTokenHash: string | null;
  onboardingTokenExpiresAt: number | null;
  recoveryCodesEncrypted: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuthSessionRecord {
  tokenHash: string;
  createdAt: number;
  expiresAt: number;
  lastUsedAt: number;
  ipAddress: string | null;
  userAgent: string | null;
}

export interface DaemonTerminalFeatureSettings {
  wsPtyPasteEnabled: boolean;
  latencyProbesEnabled: boolean;
  diagnosticsPanelEnabled: boolean;
  wsPtyPasteCanaryPercent: number;
  latencyProbesCanaryPercent: number;
  diagnosticsPanelCanaryPercent: number;
}

export interface DaemonSettingsRecord {
  preserveSessions: boolean;
  defaultPolicyAction: "ask" | "deny";
  forwardSshAuthSock: boolean;
  codexHostAccessProfileEnabled: boolean;
  terminalFeatures: DaemonTerminalFeatureSettings;
  notificationsEnabled: boolean;
  systemNotificationsEnabled: boolean;
  notificationSoundsEnabled: boolean;
  notificationEventDefaults: Record<string, boolean>;
  notificationSoundMap: Record<string, string>;
  updatedAt: Date;
}

interface SessionCleanupOptions {
  managedIds?: readonly string[];
  limit?: number;
}

/**
 * SQLite-backed database implementation
 */
export class Database {
  public readonly db: BunDatabase;
  readonly parallelHistory: ParallelHistory;
  readonly sessionLaunches: SessionLaunches;
  private schemaPath: string;

  constructor(dbPath: string = ":memory:") {
    this.db = new BunDatabase(dbPath);
    this.parallelHistory = new ParallelHistory(this.db);
    this.sessionLaunches = new SessionLaunches(this.db);
    this.schemaPath = join(dirname(__filename), "schema.sql");

    // Enable foreign keys
    this.db.run("PRAGMA foreign_keys = ON");
    this.db.run("PRAGMA busy_timeout = 1000");
    // Overwrite deleted rows, so a removed conversation cannot be read back from free pages.
    this.db.run("PRAGMA secure_delete = ON");
    // A committed event must also survive a power cut. Hooks are not sent twice.
    this.db.run("PRAGMA synchronous = FULL");
    // On macOS the disk can still hold it back. This keeps the order, so only the newest is lost.
    this.db.run("PRAGMA fullfsync = ON");
    // With WAL, a reader such as `codepiper retention` cannot make the daemon lose a write.
    try {
      this.db.run("PRAGMA journal_mode = WAL");
    } catch (error) {
      // Another process is reading the file right now. The next start switches it.
      if ((error as { code?: string }).code !== "SQLITE_BUSY") throw error;
    }
  }

  async init(): Promise<void> {
    const schema = readFileSync(this.schemaPath, "utf-8");
    this.db
      .transaction(() => {
        this.db.exec(schema);
        ensureColumns(this.db, "daemon_settings");
        ensureColumns(this.db, "auth_config");
        ensureColumns(this.db, "workflows");
        ensureColumns(this.db, "workflow_executions");
        prepareUsageRequests(this.db);

        // The old delivery queue retained an extra copy of each event beyond history expiry.
        this.db.exec(`DROP TABLE IF EXISTS event_bus_pending;
        DROP TABLE IF EXISTS event_bus_messages;
        DROP TABLE IF EXISTS event_bus_consumers`);
      })
      .immediate();
  }

  close(): void {
    this.db.close();
  }

  /**
   * Execute raw query (for testing)
   */
  query(sql: string): unknown[] {
    return this.db.query(sql).all();
  }

  createSession(params: CreateSessionParams): void {
    const createdAt = params.createdAt?.getTime() ?? Date.now();
    const stmt = this.db.prepare(`
      INSERT INTO sessions (
        id, provider, cwd, status, created_at, updated_at,
        pid, pty_cols, pty_rows, transcript_path, metadata_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      params.id,
      params.provider,
      params.cwd,
      params.status,
      createdAt,
      createdAt,
      params.pid ?? null,
      params.ptyCols ?? null,
      params.ptyRows ?? null,
      params.transcriptPath ?? null,
      params.metadata ? JSON.stringify(params.metadata) : null
    );
  }

  getSession(id: string): SessionHandle | undefined {
    const row = this.db.query("SELECT * FROM sessions WHERE id = ?").get(id) as any;
    if (!row) return undefined;

    return this.mapRowToSessionHandle(row);
  }

  updateSession(id: string, params: UpdateSessionParams): void {
    const updates: string[] = [];
    const values: SQLQueryBindings[] = [];

    if (params.status !== undefined) {
      updates.push("status = ?");
      values.push(params.status);
    }
    if (params.pid !== undefined) {
      updates.push("pid = ?");
      values.push(params.pid);
    }
    if (params.ptyRows !== undefined) {
      updates.push("pty_rows = ?");
      values.push(params.ptyRows);
    }
    if (params.ptyCols !== undefined) {
      updates.push("pty_cols = ?");
      values.push(params.ptyCols);
    }
    if (params.transcriptPath !== undefined) {
      updates.push("transcript_path = ?");
      values.push(params.transcriptPath);
    }
    if (params.metadata !== undefined) {
      updates.push("metadata_json = ?");
      values.push(JSON.stringify(params.metadata));
    }

    updates.push("updated_at = ?");
    values.push(Date.now());

    values.push(id);

    this.db.query(`UPDATE sessions SET ${updates.join(", ")} WHERE id = ?`).run(...values);
  }

  deleteSession(id: string): void {
    const stmt = this.db.prepare("DELETE FROM sessions WHERE id = ?");
    stmt.run(id);
  }

  /** The write-ahead log still holds deleted text until it is folded into the main file. */
  scrubDeleted(): void {
    this.db.run("PRAGMA wal_checkpoint(TRUNCATE)");
  }

  /** Return the IDs that were removed. */
  cleanupOldSessions(olderThanMs: number, options: SessionCleanupOptions = {}): string[] {
    if (!Number.isSafeInteger(olderThanMs) || olderThanMs <= 0) return [];
    const { managedIds = [], limit } = options;
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit <= 0)) return [];

    const cutoff = Date.now() - olderThanMs;
    const batchSize = limit ?? -1;
    return this.db.transaction(() => {
      this.parallelHistory.cleanup(cutoff, batchSize);
      this.sessionLaunches.cleanup(cutoff, batchSize);

      // Keep active workflow links intact even when the last step has already stopped.
      return this.db
        .query<{ id: string }, { $cutoff: number; $managed: string; $limit: number }>(
          `DELETE FROM sessions WHERE id IN (
            ${expiredSessionIds} ORDER BY updated_at, id LIMIT $limit
          ) RETURNING id`
        )
        .all({ $cutoff: cutoff, $managed: JSON.stringify(managedIds), $limit: batchSize })
        .map((row) => row.id);
    })();
  }

  listSessions(options: ListSessionsOptions = {}): SessionHandle[] {
    let sql = "SELECT * FROM sessions WHERE 1=1";
    const values: SQLQueryBindings[] = [];

    if (options.status) {
      sql += " AND status = ?";
      values.push(options.status);
    }
    if (options.provider) {
      sql += " AND provider = ?";
      values.push(options.provider);
    }

    if (options.parallel !== undefined) {
      sql +=
        " AND json_extract(CASE WHEN json_valid(metadata_json) THEN metadata_json END, '$.parallel.id')";
      if (options.parallel === true) sql += " IS NOT NULL";
      else {
        sql += " = ?";
        values.push(options.parallel);
      }
    }

    sql += " ORDER BY created_at DESC";

    const rows = this.db.query(sql).all(...values) as any[];

    return rows.map((row) => this.mapRowToSessionHandle(row));
  }

  listKeptSessionIds(): Set<string> {
    const rows = this.db
      .query<{ session_id: string }, []>("SELECT session_id FROM session_keeps")
      .all();
    return new Set(rows.map((row) => row.session_id));
  }

  isSessionKept(id: string): boolean {
    return !!this.db.query("SELECT 1 FROM session_keeps WHERE session_id=?").get(id);
  }

  /** Return whether the relationship changed, or undefined for a missing session. */
  setSessionKept(id: string, kept: boolean): boolean | undefined {
    return this.db.transaction(() => {
      if (!this.db.query("SELECT 1 FROM sessions WHERE id = ?").get(id)) return;
      const sql = kept
        ? "INSERT INTO session_keeps(session_id) VALUES (?) ON CONFLICT(session_id) DO NOTHING"
        : "DELETE FROM session_keeps WHERE session_id = ?";
      return this.db.query(sql).run(id).changes > 0;
    })();
  }

  listSessionTags(): Map<string, string[]> {
    const rows = this.db
      .query<{ session_id: string; tag: string }, []>(
        "SELECT session_id, tag FROM session_tags ORDER BY session_id, position"
      )
      .all();
    const tags = new Map<string, string[]>();
    for (const { session_id, tag } of rows) {
      const existing = tags.get(session_id);
      if (existing) existing.push(tag);
      else tags.set(session_id, [tag]);
    }
    return tags;
  }

  replaceSessionTags(id: string, tags: readonly string[]): string[] | undefined {
    const normalized = normalizeSessionTags(tags);
    return this.db.transaction(() => {
      if (!this.db.query("SELECT 1 FROM sessions WHERE id = ?").get(id)) return undefined;
      this.db.query("DELETE FROM session_tags WHERE session_id = ?").run(id);
      const insert = this.db.query(
        "INSERT INTO session_tags (session_id, position, tag) VALUES (?, ?, ?)"
      );
      normalized.forEach((tag, position) => {
        insert.run(id, position, tag);
      });
      return normalized;
    })();
  }

  insertEvent(params: InsertEventParams): number {
    const timestamp = params.timestamp ?? new Date();
    const stmt = this.db.query(`
      INSERT INTO events (session_id, ts, source, type, payload_json)
      VALUES (?, ?, ?, ?, ?)
    `);

    const result = stmt.run(
      params.sessionId,
      timestamp.getTime(),
      params.source,
      params.type,
      JSON.stringify(params.payload)
    );
    return Number(result.lastInsertRowid);
  }

  getEventsBySessionId(sessionId: string, options: GetEventsOptions = {}): EventRecord[] {
    let sql = "SELECT * FROM events WHERE session_id = ?";
    const values: SQLQueryBindings[] = [sessionId];

    if (options.since !== undefined) {
      sql += " AND id > ?";
      values.push(options.since);
    }
    if (options.before !== undefined) {
      sql += " AND id < ?";
      values.push(options.before);
    }
    if (options.type) {
      sql += " AND type = ?";
      values.push(options.type);
    }
    if (options.source) {
      sql += " AND source = ?";
      values.push(options.source);
    }

    const order = options.order === "desc" ? "DESC" : "ASC";
    sql += ` ORDER BY id ${order}`;

    if (options.limit) {
      sql += " LIMIT ?";
      values.push(options.limit);
    }

    const rows = this.db.query(sql).all(...values) as any[];

    return rows.map((row) => this.mapRowToEventRecord(row));
  }

  /**
   * Insert a user-facing session notification
   */
  insertSessionNotification(params: InsertSessionNotificationParams): number {
    return this.insertSessionNotificationWithStatus(params).id;
  }

  /**
   * Insert a user-facing session notification and report whether it was inserted.
   * When sourceEventId is present, treat (sourceEventId, eventType) as idempotent.
   */
  insertSessionNotificationWithStatus(
    params: InsertSessionNotificationParams
  ): InsertSessionNotificationResult {
    const sourceEventId = this.normalizeSourceEventId(params.sourceEventId);
    if (sourceEventId !== null) {
      const existingId = this.findSessionNotificationIdBySourceEvent(
        sourceEventId,
        params.eventType
      );
      if (existingId !== null) {
        return { id: existingId, inserted: false };
      }
    }

    const createdAt = params.createdAt ?? new Date();
    const stmt = this.db.prepare(`
      INSERT INTO session_notifications (
        session_id,
        provider,
        event_type,
        source_event_id,
        title,
        body,
        payload_json,
        created_at,
        read_at,
        read_source
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      params.sessionId,
      params.provider,
      params.eventType,
      sourceEventId,
      params.title,
      params.body ?? null,
      JSON.stringify(params.payload),
      createdAt.getTime(),
      params.readAt ? params.readAt.getTime() : null,
      params.readSource ?? null
    );

    const result = this.db.query("SELECT last_insert_rowid() as id").get() as { id: number };
    return { id: result.id, inserted: true };
  }

  listSessionNotifications(
    options: ListSessionNotificationsOptions = {}
  ): SessionNotificationRecord[] {
    let sql = "SELECT * FROM session_notifications WHERE 1=1";
    const values: SQLQueryBindings[] = [];

    if (options.sessionId) {
      sql += " AND session_id = ?";
      values.push(options.sessionId);
    }

    if (options.eventType) {
      sql += " AND event_type = ?";
      values.push(options.eventType);
    }

    if (options.unreadOnly) {
      sql += " AND read_at IS NULL";
    }

    if (options.before !== undefined) {
      sql += " AND id < ?";
      values.push(options.before);
    }

    sql += " ORDER BY id DESC";

    if (options.limit !== undefined) {
      const rawLimit = Number.isFinite(options.limit) ? options.limit : 0;
      const normalizedLimit = Math.max(0, Math.min(Math.floor(rawLimit), 200));
      sql += " LIMIT ?";
      values.push(normalizedLimit);
    }

    const rows = this.db.prepare(sql).all(...values) as any[];
    return rows.map((row) => this.mapRowToSessionNotificationRecord(row));
  }

  /**
   * Get unread notification counts globally and by session
   */
  getSessionNotificationCounts(): SessionNotificationCounts {
    const totalRow = this.db
      .prepare(
        `
          SELECT COUNT(*) as count
          FROM session_notifications
          WHERE read_at IS NULL
        `
      )
      .get() as any;

    const bySessionRows = this.db
      .prepare(
        `
          SELECT session_id, COUNT(*) as count
          FROM session_notifications
          WHERE read_at IS NULL
          GROUP BY session_id
        `
      )
      .all() as any[];

    const bySession: Record<string, number> = {};
    for (const row of bySessionRows) {
      bySession[row.session_id] = Number(row.count ?? 0);
    }

    return {
      totalUnread: Number(totalRow?.count ?? 0),
      bySession,
    };
  }

  markSessionNotificationRead(
    notificationId: number,
    readSource: string = "click",
    readAt: Date = new Date()
  ): boolean {
    const result = this.db
      .prepare(
        `
          UPDATE session_notifications
          SET read_at = ?, read_source = ?
          WHERE id = ? AND read_at IS NULL
        `
      )
      .run(readAt.getTime(), readSource, notificationId);

    return result.changes > 0;
  }

  /**
   * Mark notifications as read in bulk (idempotent)
   */
  markSessionNotificationsRead(options: MarkSessionNotificationsReadOptions = {}): number {
    let sql = `
      UPDATE session_notifications
      SET read_at = ?, read_source = ?
      WHERE read_at IS NULL
    `;
    const values: SQLQueryBindings[] = [
      (options.readAt ?? new Date()).getTime(),
      options.readSource ?? "bulk",
    ];

    if (options.sessionId) {
      sql += " AND session_id = ?";
      values.push(options.sessionId);
    }

    const result = this.db.prepare(sql).run(...values);
    return result.changes;
  }

  private normalizeSourceEventId(sourceEventId: unknown): number | null {
    if (!Number.isInteger(sourceEventId) || (sourceEventId as number) <= 0) {
      return null;
    }
    return sourceEventId as number;
  }

  private findSessionNotificationIdBySourceEvent(
    sourceEventId: number,
    eventType: string
  ): number | null {
    const row = this.db
      .prepare(
        `
          SELECT id
          FROM session_notifications
          WHERE source_event_id = ? AND event_type = ?
          ORDER BY id ASC
          LIMIT 1
        `
      )
      .get(sourceEventId, eventType) as { id?: unknown } | null;

    if (!(row && Number.isInteger(row.id))) {
      return null;
    }

    return row.id as number;
  }

  getSessionNotificationPrefs(sessionId: string): SessionNotificationPrefsRecord {
    const row = this.db
      .prepare(
        `
          SELECT session_id, enabled, updated_at
          FROM session_notification_prefs
          WHERE session_id = ?
        `
      )
      .get(sessionId) as any;

    if (!row) {
      return {
        sessionId,
        enabled: null,
        updatedAt: new Date(0),
      };
    }

    return {
      sessionId: row.session_id,
      enabled: row.enabled === null ? null : row.enabled !== 0,
      updatedAt: new Date(row.updated_at),
    };
  }

  /**
   * Upsert per-session notification preference override
   */
  setSessionNotificationPrefs(
    sessionId: string,
    enabled: boolean | null
  ): SessionNotificationPrefsRecord {
    const now = Date.now();
    this.db
      .prepare(
        `
          INSERT INTO session_notification_prefs (session_id, enabled, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT(session_id) DO UPDATE SET
            enabled = excluded.enabled,
            updated_at = excluded.updated_at
        `
      )
      .run(sessionId, enabled === null ? null : enabled ? 1 : 0, now);

    return {
      sessionId,
      enabled,
      updatedAt: new Date(now),
    };
  }

  listPushSubscriptions(): PushSubscriptionRecord[] {
    const rows = this.db
      .prepare(
        `
          SELECT endpoint, p256dh, auth, expiration_time, created_at, updated_at
          FROM push_subscriptions
          ORDER BY updated_at DESC
        `
      )
      .all() as any[];

    return rows.map((row) => this.mapRowToPushSubscriptionRecord(row));
  }

  upsertPushSubscription(params: UpsertPushSubscriptionParams): PushSubscriptionRecord {
    const now = Date.now();
    this.db
      .prepare(
        `
          INSERT INTO push_subscriptions (
            endpoint,
            p256dh,
            auth,
            expiration_time,
            created_at,
            updated_at
          ) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(endpoint) DO UPDATE SET
            p256dh = excluded.p256dh,
            auth = excluded.auth,
            expiration_time = excluded.expiration_time,
            updated_at = excluded.updated_at
        `
      )
      .run(
        params.endpoint,
        params.keys.p256dh,
        params.keys.auth,
        params.expirationTime ?? null,
        now,
        now
      );

    const row = this.db
      .prepare(
        `
          SELECT endpoint, p256dh, auth, expiration_time, created_at, updated_at
          FROM push_subscriptions
          WHERE endpoint = ?
        `
      )
      .get(params.endpoint) as any;

    return this.mapRowToPushSubscriptionRecord(row);
  }

  deletePushSubscription(endpoint: string): boolean {
    const result = this.db
      .prepare("DELETE FROM push_subscriptions WHERE endpoint = ?")
      .run(endpoint);
    return result.changes > 0;
  }

  getTranscriptOffset(sessionId: string, path: string): TranscriptOffset {
    const stmt = this.db.query(`
      SELECT byte_offset, last_line_hash
      FROM transcript_offsets
      WHERE session_id = ? AND path = ?
    `);

    const row = stmt.get(sessionId, path) as any;

    if (!row) {
      return { byteOffset: 0, lastLineHash: null };
    }

    return {
      byteOffset: row.byte_offset,
      lastLineHash: row.last_line_hash,
    };
  }

  updateTranscriptOffset(sessionId: string, path: string, offset: TranscriptOffset): void {
    const stmt = this.db.query(`
      INSERT INTO transcript_offsets (session_id, path, byte_offset, last_line_hash)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(session_id, path) DO UPDATE SET
        byte_offset = excluded.byte_offset,
        last_line_hash = excluded.last_line_hash
    `);

    stmt.run(sessionId, path, offset.byteOffset, offset.lastLineHash);
  }

  private mapRowToSessionHandle(row: any): SessionHandle {
    return {
      id: row.id,
      provider: row.provider as ProviderId,
      cwd: row.cwd,
      status: row.status as SessionStatus,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
      pid: row.pid ?? undefined,
      ptyRows: row.pty_rows ?? undefined,
      ptyCols: row.pty_cols ?? undefined,
      transcriptPath: row.transcript_path ?? undefined,
      metadata: row.metadata_json ? JSON.parse(row.metadata_json) : undefined,
    };
  }

  private mapRowToEventRecord(row: any): EventRecord {
    let payload: unknown;
    try {
      payload = JSON.parse(row.payload_json);
    } catch {
      // Keep the event ID usable as a cursor when an older payload is unreadable.
      payload = {};
    }
    return {
      id: row.id,
      sessionId: row.session_id,
      timestamp: new Date(row.ts),
      source: row.source as EventSource,
      type: row.type,
      payload,
    };
  }

  private mapRowToSessionNotificationRecord(row: any): SessionNotificationRecord {
    return {
      id: row.id,
      sessionId: row.session_id,
      provider: row.provider,
      eventType: row.event_type,
      sourceEventId: row.source_event_id ?? null,
      title: row.title,
      body: row.body ?? null,
      payload: JSON.parse(row.payload_json),
      createdAt: new Date(row.created_at),
      readAt: row.read_at == null ? null : new Date(row.read_at),
      readSource: row.read_source ?? null,
    };
  }

  private mapRowToPushSubscriptionRecord(row: any): PushSubscriptionRecord {
    return {
      endpoint: row.endpoint,
      keys: {
        p256dh: row.p256dh,
        auth: row.auth,
      },
      expirationTime:
        row.expiration_time === null || row.expiration_time === undefined
          ? null
          : Number(row.expiration_time),
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  createPolicy(params: CreatePolicyParams): void {
    const now = Date.now();
    const stmt = this.db.prepare(`
      INSERT INTO policies (
        id, name, description, enabled, priority, session_id, rules_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      params.id,
      params.name,
      params.description ?? null,
      (params.enabled ?? true) ? 1 : 0,
      params.priority ?? 0,
      params.sessionId ?? null,
      JSON.stringify(params.rules),
      now,
      now
    );
  }

  getPolicy(id: string): PolicyRecord | undefined {
    const stmt = this.db.prepare("SELECT * FROM policies WHERE id = ?");
    const row = stmt.get(id) as any;
    if (!row) return undefined;
    return this.mapRowToPolicyRecord(row);
  }

  updatePolicy(id: string, params: UpdatePolicyParams): void {
    const updates: string[] = [];
    const values: SQLQueryBindings[] = [];

    if (params.name !== undefined) {
      updates.push("name = ?");
      values.push(params.name);
    }
    if (params.description !== undefined) {
      updates.push("description = ?");
      values.push(params.description);
    }
    if (params.enabled !== undefined) {
      updates.push("enabled = ?");
      values.push(params.enabled ? 1 : 0);
    }
    if (params.priority !== undefined) {
      updates.push("priority = ?");
      values.push(params.priority);
    }
    if (params.rules !== undefined) {
      updates.push("rules_json = ?");
      values.push(JSON.stringify(params.rules));
    }

    updates.push("updated_at = ?");
    values.push(Date.now());

    values.push(id);

    const sql = `UPDATE policies SET ${updates.join(", ")} WHERE id = ?`;
    const stmt = this.db.prepare(sql);
    stmt.run(...values);
  }

  deletePolicy(id: string): void {
    const stmt = this.db.prepare("DELETE FROM policies WHERE id = ?");
    stmt.run(id);
  }

  listPolicies(options: ListPoliciesOptions = {}): PolicyRecord[] {
    let sql = "SELECT * FROM policies WHERE 1=1";
    const values: SQLQueryBindings[] = [];

    if (options.sessionId !== undefined) {
      if (options.sessionId === null) {
        sql += " AND session_id IS NULL";
      } else {
        sql += " AND session_id = ?";
        values.push(options.sessionId);
      }
    }
    if (options.enabled !== undefined) {
      sql += " AND enabled = ?";
      values.push(options.enabled ? 1 : 0);
    }

    sql += " ORDER BY priority DESC, created_at DESC";

    const stmt = this.db.prepare(sql);
    const rows = stmt.all(...values) as any[];

    return rows.map((row) => this.mapRowToPolicyRecord(row));
  }

  /**
   * Insert a policy decision (audit log)
   */
  insertPolicyDecision(params: InsertPolicyDecisionParams): number {
    const timestamp = params.timestamp ?? new Date();
    const stmt = this.db.prepare(`
      INSERT INTO policy_decisions (
        session_id, event_id, policy_id, tool_name, args_json, decision, reason, timestamp
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      params.sessionId,
      params.eventId ?? null,
      params.policyId ?? null,
      params.toolName,
      params.args ? JSON.stringify(params.args) : null,
      params.decision,
      params.reason ?? null,
      timestamp.getTime()
    );

    const result = this.db.query("SELECT last_insert_rowid() as id").get() as { id: number };
    return result.id;
  }

  getPolicyDecisionsBySessionId(
    sessionId: string,
    options: GetPolicyDecisionsOptions = {}
  ): PolicyDecisionRecord[] {
    let sql = "SELECT * FROM policy_decisions WHERE session_id = ?";
    const values: SQLQueryBindings[] = [sessionId];

    if (options.since !== undefined) {
      sql += " AND id > ?";
      values.push(options.since);
    }
    if (options.decision) {
      sql += " AND decision = ?";
      values.push(options.decision);
    }

    sql += " ORDER BY id ASC";

    if (options.limit) {
      sql += " LIMIT ?";
      values.push(options.limit);
    }

    const stmt = this.db.prepare(sql);
    const rows = stmt.all(...values) as any[];

    return rows.map((row) => this.mapRowToPolicyDecisionRecord(row));
  }

  private mapRowToPolicyRecord(row: any): PolicyRecord {
    return {
      id: row.id,
      name: row.name,
      description: row.description ?? undefined,
      enabled: row.enabled === 1,
      priority: row.priority,
      sessionId: row.session_id ?? undefined,
      rules: JSON.parse(row.rules_json),
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  private mapRowToPolicyDecisionRecord(row: any): PolicyDecisionRecord {
    return {
      id: row.id,
      sessionId: row.session_id,
      eventId: row.event_id ?? undefined,
      policyId: row.policy_id ?? undefined,
      toolName: row.tool_name,
      args: row.args_json ? JSON.parse(row.args_json) : undefined,
      decision: row.decision,
      reason: row.reason ?? undefined,
      timestamp: new Date(row.timestamp),
    };
  }

  // ─── Policy Set Operations ─────────────────────────────────────────

  createPolicySet(params: CreatePolicySetParams): void {
    const now = Date.now();

    // If setting as default, clear any existing default first
    if (params.isDefault) {
      this.db.prepare("UPDATE policy_sets SET is_default = 0 WHERE is_default = 1").run();
    }

    this.db
      .prepare(
        `INSERT INTO policy_sets (id, name, description, is_default, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(params.id, params.name, params.description ?? null, params.isDefault ? 1 : 0, now, now);

    // Add initial member policies
    if (params.policyIds?.length) {
      const addStmt = this.db.prepare(
        `INSERT OR IGNORE INTO policy_set_members (policy_set_id, policy_id, added_at)
         VALUES (?, ?, ?)`
      );
      for (const policyId of params.policyIds) {
        addStmt.run(params.id, policyId, now);
      }
    }
  }

  getPolicySet(id: string): PolicySetRecord | undefined {
    const row = this.db.prepare("SELECT * FROM policy_sets WHERE id = ?").get(id) as any;
    if (!row) return undefined;
    return this.mapRowToPolicySetRecord(row);
  }

  updatePolicySet(id: string, params: UpdatePolicySetParams): void {
    const updates: string[] = [];
    const values: SQLQueryBindings[] = [];

    if (params.name !== undefined) {
      updates.push("name = ?");
      values.push(params.name);
    }
    if (params.description !== undefined) {
      updates.push("description = ?");
      values.push(params.description);
    }
    if (params.isDefault !== undefined) {
      // Clear existing default if setting this one
      if (params.isDefault) {
        this.db.prepare("UPDATE policy_sets SET is_default = 0 WHERE is_default = 1").run();
      }
      updates.push("is_default = ?");
      values.push(params.isDefault ? 1 : 0);
    }

    updates.push("updated_at = ?");
    values.push(Date.now());
    values.push(id);

    this.db.prepare(`UPDATE policy_sets SET ${updates.join(", ")} WHERE id = ?`).run(...values);
  }

  deletePolicySet(id: string): void {
    this.db.prepare("DELETE FROM policy_sets WHERE id = ?").run(id);
  }

  listPolicySets(): PolicySetSummary[] {
    const rows = this.db
      .prepare(
        `SELECT ps.*,
                COUNT(DISTINCT psm.policy_id) as policy_count,
                COUNT(DISTINCT sps.session_id) as session_count
         FROM policy_sets ps
         LEFT JOIN policy_set_members psm ON ps.id = psm.policy_set_id
         LEFT JOIN session_policy_sets sps ON ps.id = sps.policy_set_id
         GROUP BY ps.id
         ORDER BY ps.name`
      )
      .all() as any[];

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description ?? undefined,
      isDefault: row.is_default === 1,
      policyCount: row.policy_count,
      sessionCount: row.session_count,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    }));
  }

  addPolicyToSet(setId: string, policyId: string): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO policy_set_members (policy_set_id, policy_id, added_at)
         VALUES (?, ?, ?)`
      )
      .run(setId, policyId, Date.now());
  }

  removePolicyFromSet(setId: string, policyId: string): void {
    this.db
      .prepare("DELETE FROM policy_set_members WHERE policy_set_id = ? AND policy_id = ?")
      .run(setId, policyId);
  }

  getPolicySetMembers(setId: string): PolicyRecord[] {
    const rows = this.db
      .prepare(
        `SELECT p.* FROM policies p
         JOIN policy_set_members psm ON p.id = psm.policy_id
         WHERE psm.policy_set_id = ?
         ORDER BY p.priority DESC, p.name`
      )
      .all(setId) as any[];

    return rows.map((row) => this.mapRowToPolicyRecord(row));
  }

  applyPolicySetToSession(sessionId: string, setId: string): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO session_policy_sets (session_id, policy_set_id, applied_at)
         VALUES (?, ?, ?)`
      )
      .run(sessionId, setId, Date.now());
  }

  removePolicySetFromSession(sessionId: string, setId: string): void {
    this.db
      .prepare("DELETE FROM session_policy_sets WHERE session_id = ? AND policy_set_id = ?")
      .run(sessionId, setId);
  }

  getSessionPolicySets(sessionId: string): PolicySetSummary[] {
    const rows = this.db
      .prepare(
        `SELECT ps.*,
                COUNT(DISTINCT psm.policy_id) as policy_count,
                (SELECT COUNT(*) FROM session_policy_sets WHERE policy_set_id = ps.id) as session_count
         FROM policy_sets ps
         JOIN session_policy_sets sps ON ps.id = sps.policy_set_id
         LEFT JOIN policy_set_members psm ON ps.id = psm.policy_set_id
         WHERE sps.session_id = ?
         GROUP BY ps.id
         ORDER BY ps.name`
      )
      .all(sessionId) as any[];

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description ?? undefined,
      isDefault: row.is_default === 1,
      policyCount: row.policy_count,
      sessionCount: row.session_count,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    }));
  }

  getEffectivePolicies(sessionId: string): PolicyRecord[] {
    const directPolicies = this.listPolicies({ sessionId, enabled: true });

    const setPolicyRows = this.db
      .prepare(
        `SELECT DISTINCT p.* FROM policies p
         JOIN policy_set_members psm ON p.id = psm.policy_id
         JOIN session_policy_sets sps ON psm.policy_set_id = sps.policy_set_id
         WHERE sps.session_id = ? AND p.enabled = 1`
      )
      .all(sessionId) as any[];
    const setPolicies = setPolicyRows.map((row) => this.mapRowToPolicyRecord(row));

    const globalPolicies = this.listPolicies({ sessionId: null as any, enabled: true });

    // Deduplicate: direct > set > global (order determines precedence for same ID)
    const seen = new Set<string>();
    const all: PolicyRecord[] = [];
    for (const policy of [...directPolicies, ...setPolicies, ...globalPolicies]) {
      if (!seen.has(policy.id)) {
        seen.add(policy.id);
        all.push(policy);
      }
    }

    // Sort by priority DESC (PolicyEngine also sorts, but this keeps the output consistent)
    all.sort((a, b) => b.priority - a.priority);
    return all;
  }

  getDefaultPolicySet(): PolicySetRecord | undefined {
    const row = this.db.prepare("SELECT * FROM policy_sets WHERE is_default = 1").get() as any;
    if (!row) return undefined;
    return this.mapRowToPolicySetRecord(row);
  }

  private mapRowToPolicySetRecord(row: any): PolicySetRecord {
    return {
      id: row.id,
      name: row.name,
      description: row.description ?? undefined,
      isDefault: row.is_default === 1,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  insertTokenUsage(params: InsertTokenUsageParams): number {
    const timestamp = params.timestamp ?? new Date();
    const stmt = this.db.query(`
      INSERT INTO token_usage (
        session_id, event_id, timestamp, model,
        prompt_tokens, completion_tokens,
        cache_creation_input_tokens, cache_read_input_tokens,
        total_tokens, message_id, reported_at, cache_write_hour_tokens
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const result = stmt.run(
      params.sessionId,
      params.eventId ?? null,
      timestamp.getTime(),
      params.model,
      params.promptTokens,
      params.completionTokens,
      params.cacheCreationInputTokens ?? 0,
      params.cacheReadInputTokens ?? 0,
      params.totalTokens,
      params.messageId ?? null,
      params.reportedAt?.getTime() ?? null,
      params.cacheWriteHourTokens ?? null
    );

    return Number(result.lastInsertRowid);
  }

  // ─── Workspace Operations ──────────────────────────────────────────

  createWorkspace(params: CreateWorkspaceParams): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO workspaces (id, name, path, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(params.id, params.name, params.path, now, now);
  }

  getWorkspace(id: string): WorkspaceRecord | undefined {
    const row = this.db.prepare("SELECT * FROM workspaces WHERE id = ?").get(id) as any;
    if (!row) return undefined;
    return this.mapRowToWorkspaceRecord(row);
  }

  updateWorkspace(id: string, params: UpdateWorkspaceParams): void {
    const updates: string[] = [];
    const values: SQLQueryBindings[] = [];

    if (params.name !== undefined) {
      updates.push("name = ?");
      values.push(params.name);
    }
    if (params.path !== undefined) {
      updates.push("path = ?");
      values.push(params.path);
    }

    updates.push("updated_at = ?");
    values.push(Date.now());
    values.push(id);

    this.db.prepare(`UPDATE workspaces SET ${updates.join(", ")} WHERE id = ?`).run(...values);
  }

  deleteWorkspace(id: string): void {
    this.db.prepare("DELETE FROM workspaces WHERE id = ?").run(id);
  }

  listWorkspaces(): WorkspaceRecord[] {
    const rows = this.db.prepare("SELECT * FROM workspaces ORDER BY name ASC").all() as any[];
    return rows.map((row) => this.mapRowToWorkspaceRecord(row));
  }

  private mapRowToWorkspaceRecord(row: any): WorkspaceRecord {
    return {
      id: row.id,
      name: row.name,
      path: row.path,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  // ─── Env Set Operations ────────────────────────────────────────────

  private encryptionKey: Buffer | null = null;

  private getEncryptionKey(): Buffer {
    if (this.encryptionKey) return this.encryptionKey;
    // Lazy-load encryption module
    const { getOrCreateEncryptionKey } = require("../crypto/encryption");
    this.encryptionKey = getOrCreateEncryptionKey();
    // biome-ignore lint/style/noNonNullAssertion: assigned on the line above
    return this.encryptionKey!;
  }

  createEnvSet(params: CreateEnvSetParams): void {
    const now = Date.now();
    const { encryptVars } = require("../crypto/encryption");
    const key = this.getEncryptionKey();
    const encryptedJson = encryptVars(params.vars, key);

    this.db
      .prepare(
        `INSERT INTO env_sets (id, name, description, encrypted_vars_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(params.id, params.name, params.description ?? null, encryptedJson, now, now);
  }

  getEnvSet(id: string): EnvSetRecord | undefined {
    const row = this.db.prepare("SELECT * FROM env_sets WHERE id = ?").get(id) as any;
    if (!row) return undefined;
    return this.mapRowToEnvSetRecord(row);
  }

  updateEnvSet(id: string, params: UpdateEnvSetParams): void {
    const updates: string[] = [];
    const values: SQLQueryBindings[] = [];

    if (params.name !== undefined) {
      updates.push("name = ?");
      values.push(params.name);
    }
    if (params.description !== undefined) {
      updates.push("description = ?");
      values.push(params.description);
    }
    if (params.vars !== undefined) {
      const { encryptVars } = require("../crypto/encryption");
      const key = this.getEncryptionKey();
      updates.push("encrypted_vars_json = ?");
      values.push(encryptVars(params.vars, key));
    }

    updates.push("updated_at = ?");
    values.push(Date.now());
    values.push(id);

    this.db.prepare(`UPDATE env_sets SET ${updates.join(", ")} WHERE id = ?`).run(...values);
  }

  deleteEnvSet(id: string): void {
    this.db.prepare("DELETE FROM env_sets WHERE id = ?").run(id);
  }

  listEnvSets(): EnvSetRecord[] {
    const rows = this.db.prepare("SELECT * FROM env_sets ORDER BY name ASC").all() as any[];
    return rows.map((row) => this.mapRowToEnvSetRecord(row));
  }

  decryptEnvSetVars(id: string): Record<string, string> {
    const row = this.db
      .prepare("SELECT encrypted_vars_json FROM env_sets WHERE id = ?")
      .get(id) as any;
    if (!row) throw new Error(`Env set not found: ${id}`);

    const { decryptVars } = require("../crypto/encryption");
    const key = this.getEncryptionKey();
    return decryptVars(row.encrypted_vars_json, key);
  }

  // ─── Auth Operations ───────────────────────────────────────────────

  hasAuthConfig(): boolean {
    const row = this.db.prepare("SELECT COUNT(*) as count FROM auth_config").get() as any;
    return row.count > 0;
  }

  getAuthConfig(): AuthConfigRecord | null {
    const row = this.db.prepare("SELECT * FROM auth_config WHERE id = 1").get() as any;
    if (!row) return null;
    return {
      passwordHash: row.password_hash,
      totpSecretEncrypted: row.totp_secret_encrypted ?? null,
      totpEnabled: row.totp_enabled === 1,
      mfaSetupPending: row.mfa_setup_pending === 1,
      onboardingTokenHash: row.onboarding_token_hash ?? null,
      onboardingTokenExpiresAt:
        typeof row.onboarding_token_expires_at === "number"
          ? row.onboarding_token_expires_at
          : null,
      recoveryCodesEncrypted: row.recovery_codes_encrypted ?? null,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  createAuthConfig(
    passwordHash: string,
    options: {
      mfaSetupPending?: boolean;
      onboardingTokenHash?: string | null;
      onboardingTokenExpiresAt?: number | null;
    } = {}
  ): void {
    const now = Date.now();
    const mfaSetupPending = options.mfaSetupPending ?? false;
    const onboardingTokenHash = options.onboardingTokenHash ?? null;
    const onboardingTokenExpiresAt = options.onboardingTokenExpiresAt ?? null;
    this.db
      .prepare(
        `INSERT INTO auth_config (
          id,
          password_hash,
          mfa_setup_pending,
          onboarding_token_hash,
          onboarding_token_expires_at,
          created_at,
          updated_at
        ) VALUES (1, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        passwordHash,
        mfaSetupPending ? 1 : 0,
        onboardingTokenHash,
        onboardingTokenExpiresAt,
        now,
        now
      );
  }

  updateAuthPassword(passwordHash: string): void {
    this.db
      .prepare("UPDATE auth_config SET password_hash = ?, updated_at = ? WHERE id = 1")
      .run(passwordHash, Date.now());
  }

  updateAuthTotp(
    encryptedSecret: string | null,
    enabled: boolean,
    recoveryCodes: string | null
  ): void {
    this.db
      .prepare(
        `UPDATE auth_config SET
          totp_secret_encrypted = ?,
          totp_enabled = ?,
          recovery_codes_encrypted = ?,
          updated_at = ?
         WHERE id = 1`
      )
      .run(encryptedSecret, enabled ? 1 : 0, recoveryCodes, Date.now());
  }

  updateAuthOnboardingState(
    mfaSetupPending: boolean,
    onboardingTokenHash: string | null,
    onboardingTokenExpiresAt: number | null
  ): void {
    this.db
      .prepare(
        `UPDATE auth_config SET
          mfa_setup_pending = ?,
          onboarding_token_hash = ?,
          onboarding_token_expires_at = ?,
          updated_at = ?
         WHERE id = 1`
      )
      .run(mfaSetupPending ? 1 : 0, onboardingTokenHash, onboardingTokenExpiresAt, Date.now());
  }

  createAuthSession(
    tokenHash: string,
    ip: string | null,
    userAgent: string | null,
    expiresAt: number
  ): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO auth_sessions (token_hash, created_at, expires_at, last_used_at, ip_address, user_agent)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(tokenHash, now, expiresAt, now, ip, userAgent);
  }

  getAuthSession(tokenHash: string): AuthSessionRecord | null {
    const row = this.db
      .query("SELECT * FROM auth_sessions WHERE token_hash = ?")
      .get(tokenHash) as any;
    if (!row) return null;
    return {
      tokenHash: row.token_hash,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      lastUsedAt: row.last_used_at,
      ipAddress: row.ip_address ?? null,
      userAgent: row.user_agent ?? null,
    };
  }

  touchAuthSession(tokenHash: string, newExpiresAt: number): void {
    this.db
      .prepare("UPDATE auth_sessions SET last_used_at = ?, expires_at = ? WHERE token_hash = ?")
      .run(Date.now(), newExpiresAt, tokenHash);
  }

  deleteAuthSession(tokenHash: string): void {
    this.db.prepare("DELETE FROM auth_sessions WHERE token_hash = ?").run(tokenHash);
  }

  deleteAllAuthSessions(): void {
    this.db.prepare("DELETE FROM auth_sessions").run();
  }

  listAuthSessions(): AuthSessionRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM auth_sessions ORDER BY last_used_at DESC")
      .all() as any[];
    return rows.map((row) => ({
      tokenHash: row.token_hash,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      lastUsedAt: row.last_used_at,
      ipAddress: row.ip_address ?? null,
      userAgent: row.user_agent ?? null,
    }));
  }

  cleanupExpiredAuthSessions(): number {
    const result = this.db
      .prepare("DELETE FROM auth_sessions WHERE expires_at < ?")
      .run(Date.now());
    return result.changes;
  }

  // ─── Daemon Settings Operations ──────────────────────────────────

  getDaemonSettings(): DaemonSettingsRecord {
    const row = this.db.query("SELECT * FROM daemon_settings WHERE id = 1").get() as any;
    if (!row) {
      return {
        preserveSessions: false,
        defaultPolicyAction: "ask",
        forwardSshAuthSock: true,
        codexHostAccessProfileEnabled: false,
        terminalFeatures: {
          wsPtyPasteEnabled: true,
          latencyProbesEnabled: true,
          diagnosticsPanelEnabled: false,
          wsPtyPasteCanaryPercent: 100,
          latencyProbesCanaryPercent: 100,
          diagnosticsPanelCanaryPercent: 0,
        },
        notificationsEnabled: false,
        systemNotificationsEnabled: false,
        notificationSoundsEnabled: true,
        notificationEventDefaults: {},
        notificationSoundMap: {},
        updatedAt: new Date(),
      };
    }
    return {
      preserveSessions: row.preserve_sessions === 1,
      defaultPolicyAction: row.default_policy_action === "deny" ? "deny" : "ask",
      forwardSshAuthSock: row.forward_ssh_auth_sock !== 0,
      codexHostAccessProfileEnabled: row.codex_host_access_profile_enabled !== 0,
      terminalFeatures: {
        wsPtyPasteEnabled: row.terminal_ws_pty_paste_enabled !== 0,
        latencyProbesEnabled: row.terminal_latency_probes_enabled !== 0,
        diagnosticsPanelEnabled: row.terminal_diagnostics_panel_enabled !== 0,
        wsPtyPasteCanaryPercent: this.normalizeCanaryPercent(
          row.terminal_ws_pty_paste_canary_percent,
          100
        ),
        latencyProbesCanaryPercent: this.normalizeCanaryPercent(
          row.terminal_latency_probes_canary_percent,
          100
        ),
        diagnosticsPanelCanaryPercent: this.normalizeCanaryPercent(
          row.terminal_diagnostics_panel_canary_percent,
          0
        ),
      },
      notificationsEnabled: row.notifications_enabled !== 0,
      systemNotificationsEnabled: row.system_notifications_enabled !== 0,
      notificationSoundsEnabled: row.notification_sounds_enabled !== 0,
      notificationEventDefaults: this.parseBooleanRecord(row.notification_event_defaults_json),
      notificationSoundMap: this.parseStringRecord(row.notification_sound_map_json),
      updatedAt: new Date(row.updated_at),
    };
  }

  updateDaemonSettings(params: {
    preserveSessions?: boolean;
    defaultPolicyAction?: "ask" | "deny";
    forwardSshAuthSock?: boolean;
    codexHostAccessProfileEnabled?: boolean;
    terminalFeatures?: Partial<DaemonTerminalFeatureSettings>;
    notificationsEnabled?: boolean;
    systemNotificationsEnabled?: boolean;
    notificationSoundsEnabled?: boolean;
    notificationEventDefaults?: Record<string, boolean>;
    notificationSoundMap?: Record<string, string>;
  }): void {
    const flag = (value?: boolean) => (value === undefined ? undefined : Number(value));
    const percent = (value: number | undefined, fallback: number) =>
      value === undefined ? undefined : this.normalizeCanaryPercent(value, fallback);
    const features = params.terminalFeatures;
    // SQLite supplies defaults for a first write. On conflict update only the supplied fields.
    const patch: Record<string, number | string | undefined> = {
      preserve_sessions: flag(params.preserveSessions),
      default_policy_action: params.defaultPolicyAction,
      forward_ssh_auth_sock: flag(params.forwardSshAuthSock),
      codex_host_access_profile_enabled: flag(params.codexHostAccessProfileEnabled),
      terminal_ws_pty_paste_enabled: flag(features?.wsPtyPasteEnabled),
      terminal_latency_probes_enabled: flag(features?.latencyProbesEnabled),
      terminal_diagnostics_panel_enabled: flag(features?.diagnosticsPanelEnabled),
      terminal_ws_pty_paste_canary_percent: percent(features?.wsPtyPasteCanaryPercent, 100),
      terminal_latency_probes_canary_percent: percent(features?.latencyProbesCanaryPercent, 100),
      terminal_diagnostics_panel_canary_percent: percent(
        features?.diagnosticsPanelCanaryPercent,
        0
      ),
      notifications_enabled: flag(params.notificationsEnabled),
      system_notifications_enabled: flag(params.systemNotificationsEnabled),
      notification_sounds_enabled: flag(params.notificationSoundsEnabled),
      notification_event_defaults_json:
        params.notificationEventDefaults === undefined
          ? undefined
          : this.toJsonRecord(params.notificationEventDefaults, "boolean"),
      notification_sound_map_json:
        params.notificationSoundMap === undefined
          ? undefined
          : this.toJsonRecord(params.notificationSoundMap, "string"),
      updated_at: Date.now(),
    };
    const fields = Object.entries(patch).filter(
      (entry): entry is [string, number | string] => entry[1] !== undefined
    );
    const keys = fields.map(([key]) => key);
    this.db
      .prepare(`INSERT INTO daemon_settings (id, ${keys.join(",")})
      VALUES (1, ${keys.map(() => "?").join(",")})
      ON CONFLICT(id) DO UPDATE SET ${keys.map((key) => `${key}=excluded.${key}`).join(",")}`)
      .run(...fields.map(([, value]) => value));
  }

  private normalizeCanaryPercent(value: unknown, fallback: number): number {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return fallback;
    }
    const rounded = Math.round(value);
    if (rounded < 0) {
      return 0;
    }
    if (rounded > 100) {
      return 100;
    }
    return rounded;
  }

  private parseBooleanRecord(value: unknown): Record<string, boolean> {
    if (typeof value !== "string" || value.trim() === "") {
      return {};
    }
    try {
      const parsed = JSON.parse(value) as unknown;
      if (!isRecord(parsed)) {
        return {};
      }
      const result: Record<string, boolean> = {};
      for (const [key, entry] of Object.entries(parsed)) {
        if (typeof entry === "boolean") {
          result[key] = entry;
        }
      }
      return result;
    } catch {
      return {};
    }
  }

  private parseStringRecord(value: unknown): Record<string, string> {
    if (typeof value !== "string" || value.trim() === "") {
      return {};
    }
    try {
      const parsed = JSON.parse(value) as unknown;
      if (!isRecord(parsed)) {
        return {};
      }
      const result: Record<string, string> = {};
      for (const [key, entry] of Object.entries(parsed)) {
        if (typeof entry === "string") {
          result[key] = entry;
        }
      }
      return result;
    } catch {
      return {};
    }
  }

  private toJsonRecord(
    value: Record<string, unknown> | undefined,
    itemType: "boolean" | "string"
  ): string {
    if (!isRecord(value)) {
      return "{}";
    }

    const normalized: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (itemType === "boolean" && typeof entry === "boolean") {
        normalized[key] = entry;
      } else if (itemType === "string" && typeof entry === "string") {
        normalized[key] = entry;
      }
    }

    return JSON.stringify(normalized);
  }

  private mapRowToEnvSetRecord(row: any): EnvSetRecord {
    const { decryptVars, maskValue } = require("../crypto/encryption");
    const key = this.getEncryptionKey();

    let maskedVars: Record<string, string> = {};
    let varCount = 0;
    try {
      const plainVars = decryptVars(row.encrypted_vars_json, key);
      varCount = Object.keys(plainVars).length;
      for (const [k, v] of Object.entries(plainVars)) {
        maskedVars[k] = maskValue(v);
      }
    } catch {
      // If decryption fails, return empty masked vars
      maskedVars = {};
    }

    return {
      id: row.id,
      name: row.name,
      description: row.description ?? undefined,
      maskedVars,
      varCount,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }
}
