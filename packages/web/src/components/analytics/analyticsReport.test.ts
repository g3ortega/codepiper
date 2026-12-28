import { describe, expect, test } from "bun:test";
import { type AnalyticsReport, analyticsCsv, loadAnalytics } from "./analyticsReport";

const overview = {
  sessionsCount: 1,
  activeSessions: 5,
  totalMessages: 5,
  totalTokens: 1600,
  inputTokens: 1000,
  outputTokens: 300,
  cacheReadTokens: 200,
  cacheCreationTokens: 100,
  cacheHitRate: 15.4,
  costEstimate: 0.02,
};

const report: AnalyticsReport = {
  range: "30d",
  overview,
  activityTimeline: [{ date: "2026-01-15", user_messages: 3, assistant_messages: 2, total: 5 }],
  tokenUsage: [
    { date: "2026-01-15", prompt: 1000, completion: 300, cacheRead: 200, cacheCreation: 100 },
  ],
  tokensByModel: [
    {
      model: "example",
      tokens: 1600,
      prompt_tokens: 1000,
      completion_tokens: 300,
      cache_read: 200,
      cache_creation: 100,
      requests: 2,
      costEstimate: 0.02,
    },
  ],
  toolUsage: [{ tool: "Read", count: 3 }],
  sessionsByProvider: [{ provider: "codex", count: 1 }],
  providers: [],
};

describe("analytics export", () => {
  test("keeps a rectangular table of the displayed metrics with explicit time scopes", () => {
    const csv = analyticsCsv(report);
    const rows = csv.trimEnd().split("\r\n");
    expect(rows[0]).toBe("Range,Section,Date (UTC),Name,Metric,Value");
    expect(rows.every((row) => row.split(",").length === 6)).toBe(true);
    expect(rows).toContain("30d,Overview,,,Tokens used,1300");
    expect(rows).toContain("30d,Overview,,,Total tokens including cache,1600");
    expect(rows).toContain("30d,Overview,,,Cache hit rate (%),15.4");
    expect(rows).toContain("now,Overview,,,Active sessions,5");
    expect(rows).toContain("30d,Activity,2026-01-15,,User messages,3");
    expect(rows).toContain("30d,Token usage,2026-01-15,,Cache read tokens,200");
    expect(rows).toContain("30d,Token usage,2026-01-15,,Cache creation tokens,100");
    expect(rows).toContain("30d,Tokens by model,,example,Estimated API cost (USD),0.02");
    expect(rows).toContain("30d,Top tools,,Read,Calls,3");
    expect(rows).toContain("30d,Sessions by provider,,codex,Sessions,1");
  });

  test("quotes commas, newlines and double quotes without exporting additional properties", () => {
    const tool = { tool: 'Línea, "two"\r\n三', count: 0, args: "not a metric" };
    const csv = analyticsCsv({ ...report, toolUsage: [tool] });
    expect(csv).toContain('30d,Top tools,,"Línea, ""two""\r\n三",Calls,0\r\n');
    expect(csv).not.toContain(tool.args);
  });

  test("treats formula-like labels as literal text even after spaces and invisible characters", () => {
    const names = ["=1", "+1", "-2", "@test", "  =x", "\ttool", "\uFEFF+1", "\u200B@x", "＝x"];
    const csv = analyticsCsv({ ...report, toolUsage: names.map((tool) => ({ tool, count: 1 })) });
    for (const name of names) expect(csv).toContain(`,Top tools,,'${name},Calls,1\r\n`);
  });

  test("loads every chart with one range and signal, tolerating missing optional metadata", async () => {
    const { signal } = new AbortController();
    const urls: string[] = [];
    const data = await loadAnalytics("today", signal, async (url, init) => {
      expect(init.signal).toBe(signal);
      if (url === "/api/providers") return new Response(null, { status: 503 });
      urls.push(url);
      return Response.json(url.includes("/overview?") ? overview : []);
    });
    expect(urls).toHaveLength(6);
    expect(urls.every((url) => url.endsWith("?range=today"))).toBe(true);
    expect(data.range).toBe("today");
    expect(data.providers).toEqual([]);
    expect(analyticsCsv(data)).toContain("today,Overview,,,Messages,5");
    expect(analyticsCsv(data)).not.toContain("Token usage");
  });

  test("refuses partial exports on a failed or malformed series", async () => {
    for (const failure of [new Response(null, { status: 500 }), Response.json([{ count: null }])]) {
      const pending = loadAnalytics("7d", new AbortController().signal, async (url) => {
        if (url.includes("/tool-usage?")) return failure;
        return Response.json(url.includes("/overview?") ? overview : []);
      });
      await expect(pending).rejects.toThrow();
    }
  });
});
