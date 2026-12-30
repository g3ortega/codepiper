import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { EARLIER_RATES } from "../config/pricing";
import { Database, type InsertTokenUsageParams } from "../db/db";
import {
  handleActivityTimeline,
  handleAnalyticsOverview,
  handleSessionsByProvider,
  handleTokensByModel,
  handleTokenUsage,
  handleToolUsage,
} from "./analyticsRoutes";

describe("Analytics API Routes", () => {
  let db: Database;
  let ctx: { db: Database };
  let now: number;

  /** Each test gives the fields that it checks. */
  const addUsage = (usage: Partial<InsertTokenUsageParams>) =>
    db.insertTokenUsage({
      sessionId: "s-claude",
      model: "claude-sonnet-4",
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      timestamp: new Date(now),
      ...usage,
    });

  const addEvent = (
    sessionId: string,
    type: string,
    payload: Record<string, unknown>,
    timestamp = new Date(now)
  ) => db.insertEvent({ sessionId, source: "transcript", type, payload, timestamp });

  async function get(handler: typeof handleTokenUsage, query = "") {
    const response = await handler(new Request(`http://localhost/analytics${query}`), ctx);
    expect(response.status).toBe(200);
    return response.json();
  }

  beforeEach(async () => {
    db = new Database(":memory:");
    await db.init();
    // Keep timestamps away from midnight boundaries to avoid date-grouping flakes
    // while still staying within the active range window relative to real "now".
    const stableNow = new Date();
    stableNow.setHours(15, 0, 0, 0);
    if (stableNow.getTime() > Date.now()) {
      stableNow.setDate(stableNow.getDate() - 1);
    }
    now = stableNow.getTime();

    for (const [id, provider, status] of [
      ["s-claude", "claude-code", "RUNNING"],
      ["s-codex", "codex", "NEEDS_INPUT"],
      ["s-old", "codex", "STOPPED"],
    ] as const)
      db.createSession({ id, provider, cwd: process.cwd(), status });

    const oldTs = now - 40 * 24 * 60 * 60 * 1000;
    db.db
      .prepare("UPDATE sessions SET created_at = ?, updated_at = ? WHERE id = ?")
      .run(oldTs, oldTs, "s-old");

    const twoHoursAgo = new Date(now - 2 * 60 * 60 * 1000);
    const twoDaysAgo = new Date(now - 2 * 24 * 60 * 60 * 1000);

    const said = (content: unknown) => ({ message: { content } });
    const call = (name: string) => ({ type: "tool_use", name });
    const reply = said([{ type: "text", text: "done" }, call("Read"), call("Read")]);
    addEvent("s-claude", "user", said("hi"), twoHoursAgo);
    addEvent("s-claude", "assistant", said("hello"), twoHoursAgo);
    addEvent("s-codex", "user", said("status?"), twoDaysAgo);
    addEvent("s-codex", "assistant", reply, twoDaysAgo);
    addEvent("s-codex", "assistant", said([call("Edit"), call("Read")]), twoHoursAgo);
    addEvent("s-old", "assistant", said([call("Delete")]), new Date(oldTs));
    db.db
      .prepare(
        "INSERT INTO events (session_id, ts, source, type, payload_json) VALUES (?, ?, ?, ?, ?)"
      )
      .run("s-codex", now, "transcript", "assistant", "{bad-json");

    addUsage({
      model: "claude-sonnet-4-5",
      promptTokens: 1_000_000,
      completionTokens: 500_000,
      cacheCreationInputTokens: 100_000,
      cacheReadInputTokens: 250_000,
      totalTokens: 1_850_000,
      timestamp: twoHoursAgo,
    });
    addUsage({
      sessionId: "s-codex",
      model: "claude-opus-4-1",
      promptTokens: 2_000_000,
      completionTokens: 1_000_000,
      totalTokens: 3_000_000,
      timestamp: twoDaysAgo,
    });
    addUsage({
      sessionId: "s-old",
      promptTokens: 9_000_000,
      totalTokens: 9_000_000,
      timestamp: new Date(oldTs),
    });

    ctx = { db };
  });

  afterEach(() => {
    db.close();
  });

  test("GET /analytics/overview returns aggregated metrics within selected range", async () => {
    expect(await get(handleAnalyticsOverview, "?range=7d")).toMatchObject({
      sessionsCount: 2,
      activeSessions: 2,
      totalTokens: 4_850_000,
      inputTokens: 3_000_000,
      outputTokens: 1_500_000,
      cacheReadTokens: 250_000,
      cacheCreationTokens: 100_000,
      totalMessages: 6,
      cacheHitRate: 7.5,
      costEstimate: 115.95,
    });
  });

  test("unknown models keep their tokens but never inherit another model's rates", async () => {
    addUsage({
      sessionId: "s-codex",
      model: "gpt-future",
      promptTokens: 500,
      completionTokens: 100,
      totalTokens: 600,
    });
    expect(await get(handleAnalyticsOverview, "?range=7d")).toMatchObject({
      totalTokens: 4_850_600,
      unpricedModels: 1,
      unpricedTokens: 600,
      costEstimate: null,
      pricedSubtotal: 115.95,
      unpricedRequests: 1,
      pricedRequests: 2,
    });
    const models = await get(handleTokensByModel, "?range=7d");
    expect(models[2]).toMatchObject({ model: "gpt-future", tokens: 600, costEstimate: null });
    db.db.run("DELETE FROM token_usage WHERE model != 'gpt-future'");
    expect(await get(handleAnalyticsOverview, "?range=7d")).toMatchObject({
      costEstimate: null,
      pricedSubtotal: null,
      unpricedRequests: 1,
      pricedRequests: 0,
    });
  });

  test("parallel tool blocks and forked copies count once, with cache duration in the estimate", async () => {
    db.db.run("DELETE FROM token_usage");
    db.db.run("DELETE FROM events");
    for (const [sessionId, cacheCreationInputTokens] of [
      ["s-claude", 600_000],
      ["s-claude", 1_000_000],
      ["s-codex", 1_000_000],
    ] as const) {
      addUsage({
        sessionId,
        eventId: addEvent(sessionId, "assistant", { message: { id: "msg_fork" } }),
        messageId: "msg_fork",
        cacheWriteHourTokens: 500_000,
        cacheCreationInputTokens,
        totalTokens: cacheCreationInputTokens,
      });
    }
    addUsage({ model: "<synthetic>" });
    expect(await get(handleAnalyticsOverview, "?range=7d")).toMatchObject({
      pricedRequests: 1,
      unpricedRequests: 0,
      totalMessages: 1,
      totalTokens: 1_000_000,
      cacheWriteHourTokens: 500_000,
      cacheUnspecifiedTokens: 0,
      costEstimate: 4.875,
    });
    expect(await get(handleTokensByModel, "?range=7d")).toHaveLength(1);
    expect(await get(handleTokenUsage, "?range=7d")).toMatchObject([{ cacheCreation: 1_000_000 }]);
    expect(await get(handleActivityTimeline, "?range=7d")).toMatchObject([
      { total: 1, assistant_messages: 1 },
    ]);
    db.db.run("DELETE FROM sessions WHERE id='s-claude'");
    expect(await get(handleAnalyticsOverview, "?range=7d")).toMatchObject({
      totalTokens: 1_000_000,
      totalMessages: 1,
    });
  });

  test("prices each Haiku 5.5 request before merging tiers, with cache tokens in the threshold", async () => {
    db.db.run("DELETE FROM token_usage");
    for (const cached of [10_000, 10_000, 10_001]) {
      addUsage({
        model: "claude-haiku-5-5",
        promptTokens: 80_000,
        completionTokens: 10_000,
        cacheCreationInputTokens: 10_000,
        cacheReadInputTokens: cached,
        totalTokens: 100_000 + cached,
      });
    }
    // Two requests at $0.01435 and one at $0.07175005.
    expect(await get(handleAnalyticsOverview)).toMatchObject({
      costEstimate: 0.10045,
      pricedRequests: 3,
      unpricedRequests: 0,
    });
    const models = await get(handleTokensByModel);
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({
      tokens: 330_001,
      requests: 3,
      cache_read: 30_001,
      costEstimate: 0.10045,
    });
  });

  test("GET /analytics/activity-timeline groups transcript activity by date", async () => {
    const body = await get(handleActivityTimeline, "?range=7d");
    expect(body.length).toBe(2);
    expect(
      body.every((entry: any) => entry.total === entry.user_messages + entry.assistant_messages)
    ).toBe(true);
    expect(body.map((entry: any) => entry.total)).toEqual([2, 4]);
  });

  test("GET /analytics/tokens-by-model computes per-model totals and cost estimate", async () => {
    const body = await get(handleTokensByModel, "?range=7d");
    expect(body).toHaveLength(2);
    expect(body[0]).toMatchObject({
      model: "claude-opus-4-1",
      tokens: 3_000_000,
      requests: 1,
      costEstimate: 105,
    });
    expect(body[1]).toMatchObject({
      model: "claude-sonnet-4-5",
      tokens: 1_850_000,
      requests: 1,
      costEstimate: 10.95,
    });
  });

  test("GET /analytics/token-usage aggregates token metrics by day", async () => {
    const body = await get(handleTokenUsage, "?range=7d");
    expect(body).toHaveLength(2);
    expect(body.map((entry: any) => entry.prompt)).toEqual([2_000_000, 1_000_000]);
    expect(body.map((entry: any) => entry.completion)).toEqual([1_000_000, 500_000]);
  });

  test("GET /analytics/sessions-by-provider returns provider distribution in range", async () => {
    const body = await get(handleSessionsByProvider, "?range=7d");
    expect(body).toHaveLength(2);
    expect(body).toEqual(
      expect.arrayContaining([
        { provider: "claude-code", count: 1 },
        { provider: "codex", count: 1 },
      ])
    );
  });

  test("GET /analytics/tool-usage extracts tool_use blocks and ignores malformed payloads", async () => {
    expect(await get(handleToolUsage, "?range=7d")).toEqual([
      { tool: "Read", count: 3 },
      { tool: "Edit", count: 1 },
    ]);
  });

  test("counts what a person wrote once, without tool results or copies in a second session", async () => {
    db.db.run("DELETE FROM token_usage");
    db.db.run("DELETE FROM events");
    const call = { type: "tool_use", id: "toolu_1", name: "Read" };
    for (const sessionId of ["s-claude", "s-codex"]) {
      addEvent(sessionId, "user", { uuid: "u1", message: { content: "Fix it" } });
      addEvent(sessionId, "assistant", { uuid: "a1", message: { content: [call] } });
      addEvent(sessionId, "user", {
        uuid: "u2",
        message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }] },
      });
      addEvent(sessionId, "attachment", {
        uuid: "q1",
        attachment: { type: "queued_command", commandMode: "prompt", prompt: "And the docs" },
      });
    }
    const today = new Date(now).toISOString().slice(0, 10);
    expect(await get(handleActivityTimeline)).toMatchObject([{ date: today, user_messages: 2 }]);
    expect(await get(handleToolUsage)).toEqual([{ tool: "Read", count: 1 }]);
  });

  test("a reply counts on the day it was given, not on the day an older build read it", async () => {
    db.db.run("DELETE FROM token_usage");
    db.db.run("DELETE FROM events");
    const day = 24 * 60 * 60 * 1000;
    for (const age of [0, 3, 40]) {
      const reportedAt = new Date(now - age * day);
      const messageId = `msg_${age}`;
      const payload = { timestamp: reportedAt.toISOString(), message: { id: messageId } };
      addUsage({
        eventId: addEvent("s-claude", "assistant", payload),
        messageId,
        promptTokens: 1,
        completionTokens: 1,
        totalTokens: 2,
        reportedAt,
      });
    }
    expect(await get(handleAnalyticsOverview)).toMatchObject({ totalMessages: 2, totalTokens: 4 });
    expect(await get(handleActivityTimeline)).toMatchObject(
      [3, 0].map((age) => ({
        date: new Date(now - age * day).toISOString().slice(0, 10),
        assistant_messages: 1,
      }))
    );
  });

  test("a price change leaves the cost of older usage as it was", async () => {
    const cost = async () => (await get(handleAnalyticsOverview, "?range=7d")).costEstimate;
    const today = await cost();
    // Opus 4.1 was used two days ago, and Sonnet 4.5 today.
    const until = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const rates = { input: 1, output: 1, cacheWrite: 1, cacheRead: 1 };
    EARLIER_RATES.push({ model: "opus-4.1", until, rates }, { model: "sonnet-4.5", until, rates });
    try {
      expect(await cost()).toBeCloseTo(today - 105 + 3, 6);
      expect(await get(handleTokensByModel)).toMatchObject([
        { model: "claude-opus-4-1", costEstimate: 3 },
        { model: "claude-sonnet-4-5", costEstimate: 10.95 },
      ]);
    } finally {
      EARLIER_RATES.length = 0;
    }
  });

  test("invalid range falls back to default 7d behavior", async () => {
    expect((await get(handleAnalyticsOverview, "?range=not-valid")).totalTokens).toBe(4_850_000);
  });
});
