import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { EARLIER_RATES } from "../config/pricing";
import { Database } from "../db/db";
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

  const makeRequest = (path: string) => new Request(`http://localhost${path}`);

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

    db.createSession({
      id: "s-claude",
      provider: "claude-code",
      cwd: process.cwd(),
      status: "RUNNING",
    });
    db.createSession({
      id: "s-codex",
      provider: "codex",
      cwd: process.cwd(),
      status: "NEEDS_INPUT",
    });
    db.createSession({
      id: "s-old",
      provider: "codex",
      cwd: process.cwd(),
      status: "STOPPED",
    });

    const oldTs = now - 40 * 24 * 60 * 60 * 1000;
    db.db
      .prepare("UPDATE sessions SET created_at = ?, updated_at = ? WHERE id = ?")
      .run(oldTs, oldTs, "s-old");

    const twoHoursAgo = new Date(now - 2 * 60 * 60 * 1000);
    const twoDaysAgo = new Date(now - 2 * 24 * 60 * 60 * 1000);

    db.insertEvent({
      sessionId: "s-claude",
      source: "transcript",
      type: "user",
      payload: { message: { content: "hi" } },
      timestamp: twoHoursAgo,
    });
    db.insertEvent({
      sessionId: "s-claude",
      source: "transcript",
      type: "assistant",
      payload: { message: { content: "hello" } },
      timestamp: twoHoursAgo,
    });
    db.insertEvent({
      sessionId: "s-codex",
      source: "transcript",
      type: "user",
      payload: { message: { content: "status?" } },
      timestamp: twoDaysAgo,
    });
    db.insertEvent({
      sessionId: "s-codex",
      source: "transcript",
      type: "assistant",
      payload: {
        message: {
          content: [
            { type: "text", text: "done" },
            { type: "tool_use", name: "Read" },
            { type: "tool_use", name: "Read" },
          ],
        },
      },
      timestamp: twoDaysAgo,
    });
    db.insertEvent({
      sessionId: "s-codex",
      source: "transcript",
      type: "assistant",
      payload: {
        message: {
          content: [
            { type: "tool_use", name: "Edit" },
            { type: "tool_use", name: "Read" },
          ],
        },
      },
      timestamp: twoHoursAgo,
    });

    db.db
      .prepare(
        "INSERT INTO events (session_id, ts, source, type, payload_json) VALUES (?, ?, ?, ?, ?)"
      )
      .run("s-codex", now, "transcript", "assistant", "{bad-json");
    db.db
      .prepare(
        "INSERT INTO events (session_id, ts, source, type, payload_json) VALUES (?, ?, ?, ?, ?)"
      )
      .run(
        "s-old",
        oldTs,
        "transcript",
        "assistant",
        JSON.stringify({ message: { content: [{ type: "tool_use", name: "Delete" }] } })
      );

    db.insertTokenUsage({
      sessionId: "s-claude",
      model: "claude-sonnet-4-5",
      promptTokens: 1_000_000,
      completionTokens: 500_000,
      cacheCreationInputTokens: 100_000,
      cacheReadInputTokens: 250_000,
      totalTokens: 1_850_000,
      timestamp: twoHoursAgo,
    });
    db.insertTokenUsage({
      sessionId: "s-codex",
      model: "claude-opus-4-1",
      promptTokens: 2_000_000,
      completionTokens: 1_000_000,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      totalTokens: 3_000_000,
      timestamp: twoDaysAgo,
    });
    db.insertTokenUsage({
      sessionId: "s-old",
      model: "claude-sonnet-4",
      promptTokens: 9_000_000,
      completionTokens: 0,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      totalTokens: 9_000_000,
      timestamp: new Date(oldTs),
    });

    ctx = { db };
  });

  afterEach(() => {
    db.close();
  });

  test("GET /analytics/overview returns aggregated metrics within selected range", async () => {
    const response = await handleAnalyticsOverview(
      makeRequest("/analytics/overview?range=7d"),
      ctx
    );
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body).toMatchObject({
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
    db.insertTokenUsage({
      sessionId: "s-codex",
      model: "gpt-future",
      promptTokens: 500,
      completionTokens: 100,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      totalTokens: 600,
      timestamp: new Date(now),
    });
    const request = makeRequest("/analytics/overview?range=7d");
    const overview = await (await handleAnalyticsOverview(request, ctx)).json();
    expect(overview).toMatchObject({
      totalTokens: 4_850_600,
      unpricedModels: 1,
      unpricedTokens: 600,
      costEstimate: null,
      pricedSubtotal: 115.95,
      unpricedRequests: 1,
      pricedRequests: 2,
    });
    const models = await (
      await handleTokensByModel(makeRequest("/analytics/tokens-by-model?range=7d"), ctx)
    ).json();
    expect(models[2]).toMatchObject({ model: "gpt-future", tokens: 600, costEstimate: null });
    db.db.run("DELETE FROM token_usage WHERE model != 'gpt-future'");
    expect(await (await handleAnalyticsOverview(request, ctx)).json()).toMatchObject({
      costEstimate: null,
      pricedSubtotal: null,
      unpricedRequests: 1,
      pricedRequests: 0,
    });
  });

  test("parallel tool blocks and forked copies count once, with cache duration in the estimate", async () => {
    db.db.run("DELETE FROM token_usage");
    db.db.run("DELETE FROM events");
    for (const [index, sessionId] of ["s-claude", "s-claude", "s-codex"].entries()) {
      const eventId = db.insertEvent({
        sessionId,
        timestamp: new Date(now),
        source: "transcript",
        type: "assistant",
        payload: { message: { id: "msg_fork" } },
      });
      db.insertTokenUsage({
        sessionId,
        eventId,
        model: "claude-sonnet-4",
        timestamp: new Date(now),
        messageId: "msg_fork",
        promptTokens: 0,
        completionTokens: 0,
        cacheWriteHourTokens: 500_000,
        cacheCreationInputTokens: index === 0 ? 600_000 : 1_000_000,
        totalTokens: index === 0 ? 600_000 : 1_000_000,
      });
    }
    db.insertTokenUsage({
      sessionId: "s-claude",
      model: "<synthetic>",
      timestamp: new Date(now),
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    });
    const req = makeRequest("/analytics/overview?range=7d");
    const report = await (await handleAnalyticsOverview(req, ctx)).json();
    expect(report).toMatchObject({
      pricedRequests: 1,
      unpricedRequests: 0,
      totalMessages: 1,
      totalTokens: 1_000_000,
      cacheWriteHourTokens: 500_000,
      cacheUnspecifiedTokens: 0,
      costEstimate: 4.875,
    });
    expect(await (await handleTokensByModel(req, ctx)).json()).toHaveLength(1);
    expect(await (await handleTokenUsage(req, ctx)).json()).toMatchObject([
      { cacheCreation: 1_000_000 },
    ]);
    expect(await (await handleActivityTimeline(req, ctx)).json()).toMatchObject([
      { total: 1, assistant_messages: 1 },
    ]);
    db.db.run("DELETE FROM sessions WHERE id='s-claude'");
    expect(await (await handleAnalyticsOverview(req, ctx)).json()).toMatchObject({
      totalTokens: 1_000_000,
      totalMessages: 1,
    });
  });

  test("prices each Haiku 5.5 request before merging tiers, with cache tokens in the threshold", async () => {
    db.db.run("DELETE FROM token_usage");
    for (const cached of [10_000, 10_000, 10_001]) {
      db.insertTokenUsage({
        sessionId: "s-claude",
        model: "claude-haiku-5-5",
        promptTokens: 80_000,
        completionTokens: 10_000,
        cacheCreationInputTokens: 10_000,
        cacheReadInputTokens: cached,
        totalTokens: 100_000 + cached,
        timestamp: new Date(now),
      });
    }
    const overview = await (
      await handleAnalyticsOverview(makeRequest("/analytics/overview"), ctx)
    ).json();
    const models = await (
      await handleTokensByModel(makeRequest("/analytics/tokens-by-model"), ctx)
    ).json();
    // Two requests at $0.01435 and one at $0.07175005.
    expect(overview).toMatchObject({
      costEstimate: 0.10045,
      pricedRequests: 3,
      unpricedRequests: 0,
    });
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({
      tokens: 330_001,
      requests: 3,
      cache_read: 30_001,
      costEstimate: 0.10045,
    });
  });

  test("GET /analytics/activity-timeline groups transcript activity by date", async () => {
    const response = await handleActivityTimeline(
      makeRequest("/analytics/activity-timeline?range=7d"),
      ctx
    );
    expect(response.status).toBe(200);

    const body = (await response.json()) as Array<{
      date: string;
      user_messages: number;
      assistant_messages: number;
      total: number;
    }>;
    expect(body.length).toBe(2);
    expect(
      body.every((entry) => entry.total === entry.user_messages + entry.assistant_messages)
    ).toBe(true);
    expect(body.map((entry) => entry.total)).toEqual([2, 4]);
  });

  test("GET /analytics/tokens-by-model computes per-model totals and cost estimate", async () => {
    const response = await handleTokensByModel(
      makeRequest("/analytics/tokens-by-model?range=7d"),
      ctx
    );
    expect(response.status).toBe(200);

    const body = (await response.json()) as Array<{
      model: string;
      tokens: number;
      requests: number;
      costEstimate: number;
    }>;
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
    const response = await handleTokenUsage(makeRequest("/analytics/token-usage?range=7d"), ctx);
    expect(response.status).toBe(200);

    const body = (await response.json()) as Array<{
      date: string;
      prompt: number;
      completion: number;
      cacheCreation: number;
      cacheRead: number;
    }>;
    expect(body).toHaveLength(2);
    expect(body.map((entry) => entry.prompt)).toEqual([2_000_000, 1_000_000]);
    expect(body.map((entry) => entry.completion)).toEqual([1_000_000, 500_000]);
  });

  test("GET /analytics/sessions-by-provider returns provider distribution in range", async () => {
    const response = await handleSessionsByProvider(
      makeRequest("/analytics/sessions-by-provider?range=7d"),
      ctx
    );
    expect(response.status).toBe(200);

    const body = (await response.json()) as Array<{ provider: string; count: number }>;
    expect(body).toHaveLength(2);
    expect(body).toEqual(
      expect.arrayContaining([
        { provider: "claude-code", count: 1 },
        { provider: "codex", count: 1 },
      ])
    );
  });

  test("GET /analytics/tool-usage extracts tool_use blocks and ignores malformed payloads", async () => {
    const response = await handleToolUsage(makeRequest("/analytics/tool-usage?range=7d"), ctx);
    expect(response.status).toBe(200);

    const body = (await response.json()) as Array<{ tool: string; count: number }>;
    expect(body).toEqual([
      { tool: "Read", count: 3 },
      { tool: "Edit", count: 1 },
    ]);
  });

  test("counts what a person wrote once, without tool results or copies in a second session", async () => {
    db.db.run("DELETE FROM token_usage");
    db.db.run("DELETE FROM events");
    const add = (sessionId: string, type: string, payload: Record<string, unknown>) =>
      db.insertEvent({ sessionId, source: "transcript", type, payload, timestamp: new Date(now) });
    const call = { type: "tool_use", id: "toolu_1", name: "Read" };
    for (const sessionId of ["s-claude", "s-codex"]) {
      add(sessionId, "user", { uuid: "u1", message: { content: "Fix it" } });
      add(sessionId, "assistant", { uuid: "a1", message: { content: [call] } });
      add(sessionId, "user", {
        uuid: "u2",
        message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }] },
      });
      add(sessionId, "attachment", {
        uuid: "q1",
        attachment: { type: "queued_command", commandMode: "prompt", prompt: "And the docs" },
      });
    }
    const today = new Date(now).toISOString().slice(0, 10);
    const activity = await handleActivityTimeline(makeRequest("/analytics/activity-timeline"), ctx);
    expect(await activity.json()).toMatchObject([{ date: today, user_messages: 2 }]);
    const tools = await handleToolUsage(makeRequest("/analytics/tool-usage"), ctx);
    expect(await tools.json()).toEqual([{ tool: "Read", count: 1 }]);
  });

  test("a reply counts on the day it was given, not on the day an older build read it", async () => {
    db.db.run("DELETE FROM token_usage");
    db.db.run("DELETE FROM events");
    const day = 24 * 60 * 60 * 1000;
    for (const age of [0, 3, 40]) {
      const reportedAt = new Date(now - age * day);
      const eventId = db.insertEvent({
        sessionId: "s-claude",
        source: "transcript",
        type: "assistant",
        payload: { timestamp: reportedAt.toISOString(), message: { id: `msg_${age}` } },
        timestamp: new Date(now),
      });
      db.insertTokenUsage({
        sessionId: "s-claude",
        eventId,
        model: "claude-sonnet-4",
        messageId: `msg_${age}`,
        promptTokens: 1,
        completionTokens: 1,
        totalTokens: 2,
        reportedAt,
        timestamp: new Date(now),
      });
    }
    const overview = await handleAnalyticsOverview(makeRequest("/analytics/overview"), ctx);
    expect(await overview.json()).toMatchObject({ totalMessages: 2, totalTokens: 4 });
    const activity = await handleActivityTimeline(makeRequest("/analytics/activity-timeline"), ctx);
    expect(await activity.json()).toMatchObject(
      [3, 0].map((age) => ({
        date: new Date(now - age * day).toISOString().slice(0, 10),
        assistant_messages: 1,
      }))
    );
  });

  test("a price change leaves the cost of older usage as it was", async () => {
    const cost = async () => {
      const request = makeRequest("/analytics/overview?range=7d");
      return (await (await handleAnalyticsOverview(request, ctx)).json()).costEstimate;
    };
    const today = await cost();
    // Opus 4.1 was used two days ago, and Sonnet 4.5 today.
    const until = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const rates = { input: 1, output: 1, cacheWrite: 1, cacheRead: 1 };
    EARLIER_RATES.push({ model: "opus-4.1", until, rates }, { model: "sonnet-4.5", until, rates });
    try {
      expect(await cost()).toBeCloseTo(today - 105 + 3, 6);
      const models = await handleTokensByModel(makeRequest("/analytics/tokens-by-model"), ctx);
      expect(await models.json()).toMatchObject([
        { model: "claude-opus-4-1", costEstimate: 3 },
        { model: "claude-sonnet-4-5", costEstimate: 10.95 },
      ]);
    } finally {
      EARLIER_RATES.length = 0;
    }
  });

  test("invalid range falls back to default 7d behavior", async () => {
    const response = await handleAnalyticsOverview(
      makeRequest("/analytics/overview?range=not-valid"),
      ctx
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.totalTokens).toBe(4_850_000);
  });
});
