import type { CostEstimate } from "@codepiper/core/src/costEstimate";
import type { ProviderInfo } from "@/types/api";

type Metrics<K extends string> = {
  [Field in K]: Field extends "costEstimate" ? number | null : number;
};

function hasMetrics(value: unknown, fields: string[]): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    fields.every((key) => {
      const metric = (value as Record<string, unknown>)[key];
      return Number.isFinite(metric) || (key === "costEstimate" && metric === null);
    })
  );
}

export async function loadAnalytics(
  range: string,
  signal: AbortSignal,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch
) {
  async function read(path: string): Promise<unknown> {
    const response = await request(path, { signal, cache: "no-store" });
    if (!response.ok) throw new Error("Could not load analytics.");
    return response.json();
  }

  const endpoint = (name: string) => `/api/analytics/${name}?range=${encodeURIComponent(range)}`;

  async function totals<K extends string>(...fields: K[]) {
    const data = await read(endpoint("overview"));
    if (!hasMetrics(data, fields)) throw new Error("Invalid analytics overview.");
    const result = data as Metrics<K> &
      CostEstimate & { completeFrom?: string; subagentsFrom?: string };
    if (result.pricedSubtotal != null && !Number.isFinite(result.pricedSubtotal))
      throw new Error("Invalid priced subtotal.");
    for (const count of [
      result.pricedRequests,
      result.unpricedRequests,
      result.unpricedModels,
      result.unpricedTokens,
      result.cacheWriteHourTokens,
      result.cacheUnspecifiedTokens,
    ]) {
      if (count !== undefined && (!Number.isSafeInteger(count) || count < 0))
        throw new Error("Invalid request count.");
    }
    if (
      result.pricingDate !== undefined &&
      (typeof result.pricingDate !== "string" || !/^\d{4}-\d\d-\d\d$/.test(result.pricingDate))
    )
      throw new Error("Invalid rate date.");
    for (const date of [result.completeFrom, result.subagentsFrom])
      if (date !== undefined && !Number.isFinite(Date.parse(date)))
        throw new Error("Invalid coverage date.");
    return result;
  }

  async function series<D extends string, K extends string>(
    name: string,
    dimension: D,
    ...fields: K[]
  ) {
    const rows = await read(endpoint(name));
    if (
      !(
        Array.isArray(rows) &&
        rows.every((row) => typeof row?.[dimension] === "string" && hasMetrics(row, fields))
      )
    ) {
      throw new Error(`Invalid analytics series: ${name}`);
    }
    return rows as (Record<D, string> & Metrics<K>)[];
  }

  const [
    overview,
    activityTimeline,
    tokensByModel,
    tokenUsage,
    toolUsage,
    sessionsByProvider,
    metadata,
  ] = await Promise.all([
    totals(
      "sessionsCount",
      "activeSessions",
      "totalMessages",
      "totalTokens",
      "inputTokens",
      "outputTokens",
      "cacheReadTokens",
      "cacheCreationTokens",
      "cacheHitRate",
      "costEstimate"
    ),
    series("activity-timeline", "date", "user_messages", "assistant_messages", "total"),
    series(
      "tokens-by-model",
      "model",
      "tokens",
      "prompt_tokens",
      "completion_tokens",
      "cache_read",
      "cache_creation",
      "requests",
      "costEstimate"
    ),
    series("token-usage", "date", "prompt", "completion", "cacheRead", "cacheCreation"),
    series("tool-usage", "tool", "count"),
    series("sessions-by-provider", "provider", "count"),
    read("/api/providers").catch(() => null),
  ]);

  const providers: ProviderInfo[] =
    metadata &&
    typeof metadata === "object" &&
    "providers" in metadata &&
    Array.isArray(metadata.providers)
      ? metadata.providers.filter((provider) => provider?.capabilities?.metricsChannel)
      : [];
  return {
    range,
    overview,
    activityTimeline,
    tokensByModel,
    tokenUsage,
    toolUsage,
    sessionsByProvider,
    providers,
  };
}

export type AnalyticsReport = Awaited<ReturnType<typeof loadAnalytics>>;

function csvCell(value: string | number): string {
  if (typeof value === "number") return String(value);
  // A quoted CSV field can still be interpreted as a formula by a spreadsheet.
  const text = /^[\s\p{Cf}]*[=+\-@＝＋－＠\t\r\n]/u.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function analyticsCsv(report: AnalyticsReport): string {
  const lines = ["Range,Section,Date (UTC),Name,Metric,Value"];
  function add(
    section: string,
    metrics: Record<string, number | string | null>,
    { date = "", name = "", range = report.range } = {}
  ) {
    for (const [metric, value] of Object.entries(metrics)) {
      lines.push([range, section, date, name, metric, value ?? "Unknown"].map(csvCell).join(","));
    }
  }

  const { overview } = report;
  add("Overview", {
    Sessions: overview.sessionsCount,
    Messages: overview.totalMessages,
    "Tokens used": overview.inputTokens + overview.outputTokens,
    "Prompt tokens": overview.inputTokens,
    "Completion tokens": overview.outputTokens,
    "Cache read tokens": overview.cacheReadTokens,
    "Cache creation tokens": overview.cacheCreationTokens,
    "Total tokens including cache": overview.totalTokens,
    "Cache hit rate (%)": overview.cacheHitRate,
    "Estimated API cost (USD)": overview.costEstimate,
    ...(overview.cacheWriteHourTokens !== undefined && {
      "One-hour cache writes (tokens)": overview.cacheWriteHourTokens,
    }),
    ...(overview.cacheUnspecifiedTokens !== undefined && {
      "Cache writes with unknown duration (tokens)": overview.cacheUnspecifiedTokens,
    }),
    ...(overview.unpricedTokens !== undefined && { "Unpriced tokens": overview.unpricedTokens }),
    ...(overview.pricingDate && { "Rates checked on": overview.pricingDate }),
    ...(overview.completeFrom && { "Complete from": overview.completeFrom }),
    ...(overview.subagentsFrom && { "Subagent tokens counted from": overview.subagentsFrom }),
    ...(overview.unpricedRequests && {
      "Unpriced requests": overview.unpricedRequests,
      "Priced requests": overview.pricedRequests ?? null,
      "Priced subtotal (USD)": overview.pricedSubtotal ?? null,
    }),
  });
  add("Overview", { "Active sessions": overview.activeSessions }, { range: "now" });

  for (const row of report.activityTimeline) {
    add(
      "Activity",
      {
        "User messages": row.user_messages,
        "Assistant messages": row.assistant_messages,
        Messages: row.total,
      },
      { date: row.date }
    );
  }
  for (const row of report.tokenUsage) {
    add(
      "Token usage",
      {
        "Prompt tokens": row.prompt,
        "Completion tokens": row.completion,
        "Cache read tokens": row.cacheRead,
        "Cache creation tokens": row.cacheCreation,
      },
      { date: row.date }
    );
  }
  for (const row of report.tokensByModel) {
    add(
      "Tokens by model",
      {
        "Tokens used": row.prompt_tokens + row.completion_tokens,
        "Prompt tokens": row.prompt_tokens,
        "Completion tokens": row.completion_tokens,
        "Cache read tokens": row.cache_read,
        "Cache creation tokens": row.cache_creation,
        "Total tokens including cache": row.tokens,
        Requests: row.requests,
        "Estimated API cost (USD)": row.costEstimate,
      },
      { name: row.model }
    );
  }
  for (const row of report.toolUsage) {
    add("Top tools", { Calls: row.count }, { name: row.tool });
  }
  for (const row of report.sessionsByProvider) {
    add("Sessions by provider", { Sessions: row.count }, { name: row.provider });
  }

  return `${lines.join("\r\n")}\r\n`;
}

export function downloadAnalytics(report: AnalyticsReport) {
  const blob = new Blob(["\uFEFF", analyticsCsv(report)], { type: "text/csv;charset=utf-8" });
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  try {
    link.href = url;
    link.download = `analytics-${report.range}.csv`;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    // Let the browser consume the download before releasing its backing object.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
