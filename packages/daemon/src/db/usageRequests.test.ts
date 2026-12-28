import { Database as SQLite } from "bun:sqlite";
import { expect, test } from "bun:test";
import { transcriptTime, transcriptUsage } from "../sessions/transcriptUsage";
import { Database } from "./db";
import { prepareUsageRequests } from "./usageRequests";

test("old transcripts supply duration and time without changing recorded tokens", () => {
  const db = new SQLite(":memory:");
  try {
    db.exec(`CREATE TABLE events(id INTEGER PRIMARY KEY,session_id TEXT,source TEXT,type TEXT,payload_json TEXT);
 CREATE TABLE token_usage(id INTEGER PRIMARY KEY,session_id TEXT,event_id INTEGER,timestamp INTEGER,model TEXT,
 prompt_tokens INTEGER,completion_tokens INTEGER,total_tokens INTEGER,cache_creation_input_tokens INTEGER,cache_read_input_tokens INTEGER);`);
    const insert = db.query("INSERT INTO events VALUES (?, 's','transcript','assistant',?)");
    for (const id of [1, 2, 3, 4, 5]) {
      const payload = {
        timestamp: new Date(1600000000000).toISOString(),
        message: {
          id: id === 4 ? "distinct" : "msg_same",
          usage: {
            input_tokens: 5,
            output_tokens: 5,
            cache_creation_input_tokens: 20,
            cache_creation: { ephemeral_1h_input_tokens: 13, ephemeral_5m_input_tokens: 7 },
          },
        },
      };
      insert.run(id, id === 5 ? "{bad" : JSON.stringify(payload));
      db.run("INSERT INTO token_usage VALUES (?, 's',?,42,'claude-sonnet-4',5,?, ?,20,0)", [
        id,
        id,
        id === 3 ? 3 : 5,
        id === 3 ? 28 : 30,
      ]);
    }
    prepareUsageRequests(db);
    prepareUsageRequests(db);
    expect(db.query("SELECT COUNT(*) AS n FROM token_usage").get()).toEqual({ n: 5 });
    expect(
      db
        .query(
          "SELECT id, timestamp,cache_write_hour_tokens as hour FROM usage_requests ORDER BY id"
        )
        .all()
    ).toEqual([
      { id: 1, timestamp: 1600000000000, hour: 13 },
      { id: 4, timestamp: 1600000000000, hour: 13 },
      { id: 5, timestamp: 42, hour: null },
    ]);
    db.run("DELETE FROM token_usage WHERE id=1");
    expect(db.query("SELECT id FROM usage_requests ORDER BY id").all()).toEqual([
      { id: 2 },
      { id: 4 },
      { id: 5 },
    ]);
  } finally {
    db.close();
  }
});

test("ignores synthetic empty usage and never adds the cache split to its total", () => {
  const sample = (usage: unknown) => transcriptUsage({ message: { model: "unknown", usage } });
  expect(sample({})).toBeUndefined();
  expect(sample({ input_tokens: 0, output_tokens: 0 })).toBeUndefined();
  expect(
    sample({ cache_creation: { ephemeral_1h_input_tokens: 8, ephemeral_5m_input_tokens: 2 } })
  ).toMatchObject({ totalTokens: 10, cacheWriteHourTokens: 8 });
  expect(
    sample({
      cache_creation_input_tokens: 10,
      cache_creation: { ephemeral_1h_input_tokens: 8, ephemeral_5m_input_tokens: 2 },
    })
  ).toMatchObject({ totalTokens: 10, cacheWriteHourTokens: 8 });
  expect(
    sample({ cache_creation_input_tokens: 3, cache_creation: { ephemeral_1h_input_tokens: 8 } })
      ?.cacheWriteHourTokens
  ).toBeUndefined();
  expect(transcriptTime("yesterday")).toBeUndefined();
  expect(transcriptTime("2026-01-02T03:04:05+01:00")?.toISOString()).toBe(
    "2026-01-02T02:04:05.000Z"
  );
});

test("history paging, transcript reports and event cleanup have matching indexes", async () => {
  const db = new Database(":memory:");
  try {
    await db.init();
    const plan = (query: string) =>
      db.db
        .query<{ detail: string }, []>(`EXPLAIN QUERY PLAN ${query}`)
        .all()
        .map((row) => row.detail)
        .join("\n");
    expect(
      plan(
        "SELECT id FROM events WHERE session_id='old' AND source='transcript' AND id<999 ORDER BY id DESC LIMIT 20"
      )
    ).toContain("idx_events_session_source_id");
    expect(
      plan(
        "SELECT COUNT(*) FROM events WHERE source='transcript' AND type='assistant' AND ts BETWEEN 10 AND 20"
      )
    ).toContain("idx_events_source_type_ts");
    for (const table of ["policy_decisions", "transcript_content", "token_usage"])
      expect(plan(`SELECT id FROM ${table} WHERE event_id=1111`)).toContain(`idx_${table}_event`);
  } finally {
    db.close();
  }
});
