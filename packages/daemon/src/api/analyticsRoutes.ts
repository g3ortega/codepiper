import { isRecord } from "../../../core";
import { readMessage } from "../../../core/src/history";
import {
  calculateCost,
  getPricingForModel,
  LONG_PROMPT_THRESHOLD,
  PRICING_DATE,
  pricePeriods,
} from "../config/pricing";
import { usageCoverage } from "../db/usageRequests";
import { transcriptTime } from "../sessions/transcriptUsage";
import type { RouteContext } from "./routes";

type Context = Pick<RouteContext, "db">;

interface TimeRange {
  start: number;
  end: number;
}

function parseTimeRange(url: URL): TimeRange {
  const range = url.searchParams.get("range") || "7d";
  const now = Date.now();

  switch (range) {
    case "today":
      return {
        start: new Date(new Date().setHours(0, 0, 0, 0)).getTime(),
        end: now,
      };
    case "7d":
      return { start: now - 7 * 24 * 60 * 60 * 1000, end: now };
    case "30d":
      return { start: now - 30 * 24 * 60 * 60 * 1000, end: now };
    case "all":
      return { start: 0, end: now };
    default:
      return { start: now - 7 * 24 * 60 * 60 * 1000, end: now };
  }
}

interface Usage {
  model: string;
  tokens: number;
  prompt_tokens: number;
  completion_tokens: number;
  cache_read: number;
  cache_creation: number;
  cache_hour: number;
  cache_unspecified: number;
  requests: number;
}

function byModel(ctx: Context, { start, end }: TimeRange) {
  // Choose the tier per request before summing. A million tokens across short
  // prompts is billed differently from one million-token prompt.
  const usage = ctx.db.db.query<Usage & { longPrompt: number }, [number, number, number]>(
    `SELECT model, prompt_tokens + cache_read_input_tokens + cache_creation_input_tokens > ? AS longPrompt,
        SUM(total_tokens) AS tokens, SUM(prompt_tokens) AS prompt_tokens,
        SUM(completion_tokens) AS completion_tokens, SUM(cache_read_input_tokens) AS cache_read,
        SUM(cache_creation_input_tokens) AS cache_creation, COUNT(*) AS requests,
        COALESCE(SUM(cache_write_hour_tokens),0) AS cache_hour,
        SUM(CASE WHEN cache_write_hour_tokens IS NULL THEN cache_creation_input_tokens ELSE 0 END) AS cache_unspecified
      FROM usage_requests WHERE timestamp BETWEEN ? AND ?
      GROUP BY model, longPrompt`
  );
  const rows = pricePeriods(start, end).flatMap((period) =>
    usage
      .all(LONG_PROMPT_THRESHOLD, period.start, period.end)
      .map((row) => ({ ...row, time: period.start }))
  );
  const models = new Map<string, Usage & { costEstimate: number | null }>();
  for (const { longPrompt, time, ...row } of rows) {
    const rate = getPricingForModel(row.model, !!longPrompt, time);
    const cost = rate
      ? calculateCost(
          row.prompt_tokens,
          row.completion_tokens,
          row.cache_creation,
          row.cache_read,
          rate,
          row.cache_hour
        )
      : null;
    const existing = models.get(row.model);
    if (!existing) {
      models.set(row.model, { ...row, costEstimate: cost });
      continue;
    }
    existing.tokens += row.tokens;
    existing.prompt_tokens += row.prompt_tokens;
    existing.completion_tokens += row.completion_tokens;
    existing.cache_read += row.cache_read;
    existing.cache_creation += row.cache_creation;
    existing.cache_hour += row.cache_hour;
    existing.cache_unspecified += row.cache_unspecified;
    existing.requests += row.requests;
    existing.costEstimate =
      cost === null || existing.costEstimate === null ? null : existing.costEstimate + cost;
  }
  return [...models.values()];
}

function dollars(amount: number) {
  return Math.round(amount * 1_000_000) / 1_000_000;
}

// Older builds stored the time at which they read the line, never an earlier one.
const repliedAt =
  "COALESCE((SELECT reported_at FROM token_usage WHERE event_id=events.id LIMIT 1), ts)";

// Identified parallel blocks can share one billed reply. Keep ordinary events,
// including legacy transcripts without a corresponding usage record.
const repliesInRange = `source='transcript' AND type='assistant' AND ts BETWEEN ?1 AND ?2
  AND ${repliedAt}>=?1 AND NOT EXISTS (
    SELECT 1 FROM token_usage u WHERE u.event_id=events.id AND u.message_id IS NOT NULL
      AND u.total_tokens>0 AND NOT EXISTS (SELECT 1 FROM usage_requests r WHERE r.id=u.id)
  )`;

const SLICE_MS = 15;

function parseRecord(json: string) {
  try {
    const value: unknown = JSON.parse(json);
    return isRecord(value) ? value : undefined;
  } catch {
    return;
  }
}

/** Visits transcript rows in short slices, so that a long report never holds up the daemon. */
async function visitRows(
  ctx: Context,
  { start, end }: TimeRange,
  type: string,
  wanted: string,
  visit: (row: Record<string, unknown>, id: number, time: number) => void
) {
  const query = ctx.db.db.query<
    { id: number; ts: number; payload: string | null },
    [string, number, number, number]
  >(
    `SELECT id, ts, CASE WHEN ${wanted} THEN payload_json END AS payload FROM events
     WHERE source='transcript' AND type=? AND (ts,id)>(?,?) AND ts<=? ORDER BY ts,id`
  );
  let last = { ts: start, id: 0 };
  let done = false;
  while (!done) {
    done = true;
    const pause = performance.now() + SLICE_MS;
    for (const row of query.iterate(type, last.ts, last.id, end)) {
      last = row;
      if (row.payload !== null) {
        const payload = parseRecord(row.payload);
        // Older builds stored the time at which they read the line.
        const said = transcriptTime(payload?.timestamp)?.getTime() ?? row.ts;
        if (payload && said >= start) visit(payload, row.id, said);
      }
      if (performance.now() > pause) {
        done = false;
        break;
      }
    }
    if (!done) await new Promise((resolve) => setImmediate(resolve));
  }
}

/** The times of what people wrote. A copy in a second session counts once. */
async function promptTimes(ctx: Context, range: TimeRange) {
  const prompts = new Map<unknown, number>();
  for (const [type, wanted] of [
    ["user", `instr(payload_json,'"type":"tool_result"')=0`],
    ["attachment", `instr(payload_json,'"queued_command"')>0`],
  ] as const)
    await visitRows(ctx, range, type, wanted, (payload, id, time) => {
      if (readMessage(type, payload)?.role === "user") prompts.set(payload.uuid ?? id, time);
    });
  return [...prompts.values()];
}

export async function handleAnalyticsOverview(req: Request, ctx: Context): Promise<Response> {
  const range = parseTimeRange(new URL(req.url));
  const { start, end } = range;
  const sessions = ctx.db.db
    .query<{ sessionsCount: number; activeSessions: number }, [number, number]>(
      `SELECT (SELECT COUNT(*) FROM sessions WHERE created_at BETWEEN ? AND ?) AS sessionsCount,
      (SELECT COUNT(*) FROM sessions WHERE status IN ('RUNNING','STARTING','NEEDS_INPUT','NEEDS_PERMISSION')) AS activeSessions`
    )
    .get(start, end);
  const replies = ctx.db.db
    .query<{ count: number }, [number, number]>(
      `SELECT COUNT(*) AS count FROM events
       WHERE ${repliesInRange}`
    )
    .get(start, end);
  const prompts = await promptTimes(ctx, range);
  const totals = {
    totalTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    unpricedRequests: 0,
    unpricedTokens: 0,
    unpricedModels: 0,
    cacheWriteHourTokens: 0,
    cacheUnspecifiedTokens: 0,
    pricedRequests: 0,
  };
  let subtotal = 0;
  for (const row of byModel(ctx, range)) {
    totals.totalTokens += row.tokens;
    totals.inputTokens += row.prompt_tokens;
    totals.outputTokens += row.completion_tokens;
    totals.cacheReadTokens += row.cache_read;
    totals.cacheCreationTokens += row.cache_creation;
    totals.cacheWriteHourTokens += row.cache_hour;
    totals.cacheUnspecifiedTokens += row.cache_unspecified;
    if (row.costEstimate === null) {
      totals.unpricedTokens += row.tokens;
      totals.unpricedModels++;
      totals.unpricedRequests += row.requests;
    } else {
      subtotal += row.costEstimate;
      totals.pricedRequests += row.requests;
    }
  }
  const input = totals.inputTokens + totals.cacheCreationTokens + totals.cacheReadTokens;
  return Response.json({
    ...sessions,
    ...totals,
    totalMessages: (replies?.count ?? 0) + prompts.length,
    cacheHitRate: input ? Math.round((1000 * totals.cacheReadTokens) / input) / 10 : 0,
    costEstimate: totals.unpricedRequests ? null : dollars(subtotal),
    pricedSubtotal: totals.pricedRequests ? dollars(subtotal) : null,
    pricingDate: PRICING_DATE,
    ...usageCoverage(ctx.db.db, start),
  });
}

export async function handleActivityTimeline(req: Request, ctx: Context): Promise<Response> {
  const range = parseTimeRange(new URL(req.url));
  const days = new Map<string, { user: number; assistant: number }>();
  const day = (date: string) => {
    const counts = days.get(date) ?? { user: 0, assistant: 0 };
    days.set(date, counts);
    return counts;
  };
  const replies = ctx.db.db
    .query<{ date: string; count: number }, [number, number]>(
      `SELECT DATE(${repliedAt} / 1000, 'unixepoch') AS date, COUNT(*) AS count FROM events
       WHERE ${repliesInRange} GROUP BY date`
    )
    .all(range.start, range.end);
  for (const { date, count } of replies) day(date).assistant = count;
  for (const time of await promptTimes(ctx, range))
    day(new Date(time).toISOString().slice(0, 10)).user++;
  const data = [...days]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, { user, assistant }]) => ({
      date,
      user_messages: user,
      assistant_messages: assistant,
      total: user + assistant,
    }));
  return Response.json(data);
}

export async function handleTokensByModel(req: Request, ctx: Context): Promise<Response> {
  const models = byModel(ctx, parseTimeRange(new URL(req.url)));
  models.sort((a, b) => b.tokens - a.tokens || a.model.localeCompare(b.model));
  return Response.json(
    models.map((row) => ({
      ...row,
      costEstimate: row.costEstimate === null ? null : dollars(row.costEstimate),
    }))
  );
}

export async function handleTokenUsage(req: Request, ctx: Context): Promise<Response> {
  const url = new URL(req.url);
  const { start, end } = parseTimeRange(url);

  const data = ctx.db.db
    .prepare(
      `SELECT
        DATE(timestamp / 1000, 'unixepoch') as date,
        COALESCE(SUM(prompt_tokens), 0) as prompt,
        COALESCE(SUM(completion_tokens), 0) as completion,
        COALESCE(SUM(cache_creation_input_tokens), 0) as cacheCreation,
        COALESCE(SUM(cache_read_input_tokens), 0) as cacheRead
      FROM usage_requests
      WHERE timestamp >= ? AND timestamp <= ?
      GROUP BY date
      ORDER BY date`
    )
    .all(start, end);

  return Response.json(data);
}

export async function handleSessionsByProvider(req: Request, ctx: Context): Promise<Response> {
  const url = new URL(req.url);
  const { start, end } = parseTimeRange(url);

  const data = ctx.db.db
    .prepare(
      `SELECT provider, COUNT(*) as count
      FROM sessions
      WHERE created_at >= ? AND created_at <= ?
      GROUP BY provider
      ORDER BY count DESC`
    )
    .all(start, end);

  return Response.json(data);
}

export async function handleToolUsage(req: Request, ctx: Context): Promise<Response> {
  const toolCounts = new Map<string, number>();
  const counted = new Set<string>();
  // Tool calls may share a message ID. Unlike usage, each call counts, but a copy
  // of the same call in a second session does not.
  await visitRows(
    ctx,
    parseTimeRange(new URL(req.url)),
    "assistant",
    `instr(payload_json,'"tool_use"')>0`,
    ({ message }) => {
      const blocks = isRecord(message) && Array.isArray(message.content) ? message.content : [];
      for (const block of blocks) {
        if (block?.type !== "tool_use" || typeof block.name !== "string" || !block.name) continue;
        if (typeof block.id === "string") {
          if (counted.has(block.id)) continue;
          counted.add(block.id);
        }
        toolCounts.set(block.name, (toolCounts.get(block.name) ?? 0) + 1);
      }
    }
  );
  const data = Array.from(toolCounts, ([tool, count]) => ({ tool, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 15);

  return Response.json(data);
}

export async function handlePolicyDecisions(req: Request, ctx: Context): Promise<Response> {
  const url = new URL(req.url);
  const { start, end } = parseTimeRange(url);

  const data = ctx.db.db
    .prepare(
      `SELECT
        DATE(timestamp / 1000, 'unixepoch') as date,
        decision,
        COUNT(*) as count
      FROM policy_decisions
      WHERE timestamp >= ? AND timestamp <= ?
      GROUP BY date, decision
      ORDER BY date`
    )
    .all(start, end);

  return Response.json(data);
}
