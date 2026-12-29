import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "./db";

describe("Database - Token Usage", () => {
  let db: Database;

  beforeEach(async () => {
    db = new Database(":memory:");
    await db.init();

    db.createSession({
      id: "test-session-1",
      provider: "claude-code",
      cwd: "/tmp/test",
      status: "RUNNING",
    });
  });

  afterEach(() => db.close());

  test("each message contributes its most complete usage once, even with multiple tool blocks", () => {
    for (const output of [2, 6, 6])
      db.insertTokenUsage({
        sessionId: "test-session-1",
        model: "sonnet",
        promptTokens: 10,
        messageId: "msg_tool_pair",
        completionTokens: output,
        totalTokens: 10 + output,
      });
    expect(db.query("SELECT id FROM token_usage")).toHaveLength(3);
    expect(db.query("SELECT total_tokens FROM usage_requests")).toEqual([{ total_tokens: 16 }]);
  });

  test("stores every usage field and removes it with its session", () => {
    const id = db.insertTokenUsage({
      sessionId: "test-session-1",
      timestamp: new Date(42),
      model: "claude-sonnet-4-5",
      promptTokens: 1000,
      completionTokens: 500,
      cacheCreationInputTokens: 200,
      cacheReadInputTokens: 100,
      cacheWriteHourTokens: 150,
      totalTokens: 1800,
      messageId: "msg_1",
      reportedAt: new Date(41),
    });
    expect(db.query("SELECT * FROM token_usage")).toEqual([
      {
        id,
        session_id: "test-session-1",
        event_id: null,
        timestamp: 42,
        model: "claude-sonnet-4-5",
        prompt_tokens: 1000,
        completion_tokens: 500,
        cache_creation_input_tokens: 200,
        cache_read_input_tokens: 100,
        cache_write_hour_tokens: 150,
        total_tokens: 1800,
        estimated_cost_usd: null,
        actual_cost_usd: null,
        cost_difference_usd: null,
        message_id: "msg_1",
        reported_at: 41,
      },
    ]);
    db.deleteSession("test-session-1");
    expect(db.query("SELECT * FROM token_usage")).toEqual([]);
  });

  test("an older file keeps its retired tables until the session goes, and drops duplicate indexes", async () => {
    db.db.exec(`CREATE TABLE model_switches (
        id INTEGER PRIMARY KEY, to_model TEXT,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE);
      CREATE TABLE transcript_content (
        id INTEGER PRIMARY KEY, content TEXT,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE);
      INSERT INTO model_switches VALUES (1, 'opus', 'test-session-1');
      INSERT INTO transcript_content VALUES (1, 'note', 'test-session-1');
      CREATE INDEX idx_token_usage_session ON token_usage(session_id);
      CREATE INDEX idx_token_usage_timestamp ON token_usage(timestamp);
      CREATE INDEX idx_token_usage_model ON token_usage(model);`);
    await db.init();
    expect(db.query("SELECT to_model FROM model_switches")).toEqual([{ to_model: "opus" }]);
    expect(db.query("SELECT content FROM transcript_content")).toEqual([{ content: "note" }]);
    expect(db.query("SELECT name FROM sqlite_master WHERE name GLOB 'idx_token_usage_*'")).toEqual([
      { name: "idx_token_usage_event" },
      { name: "idx_token_usage_session_timestamp" },
    ]);
    db.deleteSession("test-session-1");
    expect(db.query("SELECT id FROM model_switches")).toEqual([]);
    expect(db.query("SELECT id FROM transcript_content")).toEqual([]);
  });
});
