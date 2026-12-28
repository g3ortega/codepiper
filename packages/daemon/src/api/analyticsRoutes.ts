import type { EventBus } from "../../../core";
import {
  calculateCost,
  getPricingForModel,
  LONG_PROMPT_THRESHOLD,
  PRICING_DATE,
} from "../config/pricing";
import type { Database } from "../db/db";
import type { AuditLogger } from "../sessions/auditLogger";
import type { PolicyEngine } from "../sessions/policyEngine";
import type { SessionManager } from "../sessions/sessionManager";

export interface RouteContext {
  sessionManager: SessionManager;
  db: Database;
  eventBus: EventBus;
  policyEngine: PolicyEngine;
  auditLogger: AuditLogger;
}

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

function byModel(ctx: RouteContext, { start, end }: TimeRange) {
  // Choose the tier per request before summing. A million tokens across short
  // prompts is billed differently from one million-token prompt.
  const rows = ctx.db.db
    .query<Usage & { longPrompt: number }, [number, number, number]>(
      `SELECT model, prompt_tokens + cache_read_input_tokens + cache_creation_input_tokens > ? AS longPrompt,
        SUM(total_tokens) AS tokens, SUM(prompt_tokens) AS prompt_tokens,
        SUM(completion_tokens) AS completion_tokens, SUM(cache_read_input_tokens) AS cache_read,
        SUM(cache_creation_input_tokens) AS cache_creation, COUNT(*) AS requests,
        COALESCE(SUM(cache_write_hour_tokens),0) AS cache_hour,
        SUM(CASE WHEN cache_write_hour_tokens IS NULL THEN cache_creation_input_tokens ELSE 0 END) AS cache_unspecified
      FROM usage_requests WHERE timestamp BETWEEN ? AND ?
      GROUP BY model, longPrompt`
    )
    .all(LONG_PROMPT_THRESHOLD, start, end);
  const models = new Map<string, Usage & { costEstimate: number | null }>();
  for (const { longPrompt, ...row } of rows) {
    const rate = getPricingForModel(row.model, !!longPrompt);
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

// Identified parallel blocks can share one billed reply. Keep ordinary events,
// including legacy transcripts without a corresponding usage record.
const messagesInRange = `source='transcript' AND type IN ('user','assistant') AND ts BETWEEN ? AND ?
  AND (type='user' OR NOT EXISTS (
    SELECT 1 FROM token_usage u WHERE u.event_id=events.id AND u.message_id IS NOT NULL
      AND u.total_tokens>0 AND NOT EXISTS (SELECT 1 FROM usage_requests r WHERE r.id=u.id)
  ))`;

export async function handleAnalyticsOverview(req: Request, ctx: RouteContext): Promise<Response> {
  const range = parseTimeRange(new URL(req.url));
  const { start, end } = range;
  const sessions = ctx.db.db
    .query<{ sessionsCount: number; activeSessions: number }, [number, number]>(
      `SELECT (SELECT COUNT(*) FROM sessions WHERE created_at BETWEEN ? AND ?) AS sessionsCount,
      (SELECT COUNT(*) FROM sessions WHERE status IN ('RUNNING','STARTING','NEEDS_INPUT','NEEDS_PERMISSION')) AS activeSessions`
    )
    .get(start, end);
  const messages = ctx.db.db
    .query<{ count: number }, [number, number]>(
      `SELECT COUNT(*) AS count FROM events
       WHERE ${messagesInRange}`
    )
    .get(start, end);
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
    totalMessages: messages?.count ?? 0,
    cacheHitRate: input ? Math.round((1000 * totals.cacheReadTokens) / input) / 10 : 0,
    costEstimate: totals.unpricedRequests ? null : dollars(subtotal),
    pricedSubtotal: totals.pricedRequests ? dollars(subtotal) : null,
    pricingDate: PRICING_DATE,
  });
}

export async function handleActivityTimeline(req: Request, ctx: RouteContext): Promise<Response> {
  const url = new URL(req.url);
  const { start, end } = parseTimeRange(url);

  const data = ctx.db.db
    .prepare(
      `SELECT
        DATE(ts / 1000, 'unixepoch') as date,
        SUM(CASE WHEN type = 'user' THEN 1 ELSE 0 END) as user_messages,
        SUM(CASE WHEN type = 'assistant' THEN 1 ELSE 0 END) as assistant_messages,
        COUNT(*) as total
      FROM events
      WHERE ${messagesInRange}
      GROUP BY date
      ORDER BY date`
    )
    .all(start, end);

  return Response.json(data);
}

export async function handleTokensByModel(req: Request, ctx: RouteContext): Promise<Response> {
  const models = byModel(ctx, parseTimeRange(new URL(req.url)));
  models.sort((a, b) => b.tokens - a.tokens || a.model.localeCompare(b.model));
  return Response.json(
    models.map((row) => ({
      ...row,
      costEstimate: row.costEstimate === null ? null : dollars(row.costEstimate),
    }))
  );
}

export async function handleTokenUsage(req: Request, ctx: RouteContext): Promise<Response> {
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

export async function handleSessionsByProvider(req: Request, ctx: RouteContext): Promise<Response> {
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

export async function handleToolUsage(req: Request, ctx: RouteContext): Promise<Response> {
  const url = new URL(req.url);
  const { start, end } = parseTimeRange(url);

  // Tool blocks may share a message ID. Unlike usage, each block counts.
  const rows = ctx.db.db.query<{ payload_json: string }, [number, number]>(
    `SELECT payload_json FROM events WHERE source='transcript' AND type='assistant' AND ts BETWEEN ? AND ?`
  );
  const toolCounts = new Map<string, number>();
  for (const row of rows.iterate(start, end)) {
    let blocks: unknown;
    try {
      blocks = JSON.parse(row.payload_json)?.message?.content;
    } catch {
      continue;
    }
    if (!Array.isArray(blocks)) continue;
    for (const block of blocks) {
      if (block?.type === "tool_use" && typeof block.name === "string" && block.name)
        toolCounts.set(block.name, (toolCounts.get(block.name) ?? 0) + 1);
    }
  }
  const data = Array.from(toolCounts, ([tool, count]) => ({ tool, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 15);

  return Response.json(data);
}

export async function handlePolicyDecisions(req: Request, ctx: RouteContext): Promise<Response> {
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
