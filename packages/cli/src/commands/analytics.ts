import { type CostEstimate, displayCost } from "../../../core/src/costEstimate";
import { daemonJson } from "../lib/api";
import { getOption, getPositional, getSocket } from "../lib/args";
import { colors, formatDate, info, table } from "../lib/format";

const ranges: Record<string, string> = { 1: "today", 7: "7d", 30: "30d", 0: "all" };

async function showOverview(socket: string, range: string): Promise<void> {
  const data = await daemonJson<
    CostEstimate & {
      sessionsCount: number;
      activeSessions: number;
      totalTokens: number;
      totalMessages: number;
      cacheHitRate: number;
      completeFrom?: string;
      subagentsFrom?: string;
    }
  >(`/analytics/overview?range=${range}`, { socket });

  console.log(`${colors.bold}Analytics Overview${colors.reset} (range: ${range})\n`);
  info("Total sessions", String(data.sessionsCount ?? 0));
  info("Active sessions", String(data.activeSessions ?? 0));
  info("Total tokens", (data.totalTokens ?? 0).toLocaleString());
  info("Total messages", String(data.totalMessages ?? 0));
  info("Cache hit rate", `${data.cacheHitRate ?? 0}%`);
  if (data.completeFrom)
    info("Complete from", `${formatDate(data.completeFrom)}. Older sessions were deleted`);
  const since = data.subagentsFrom && `, from ${formatDate(data.subagentsFrom)}`;
  info("Subagent tokens count", `when it finishes${since ?? ""}`);
  if (data.costEstimate !== undefined) {
    info("Estimated API cost", displayCost(data.costEstimate));
    if (data.pricingDate) info("Rates checked on", data.pricingDate);
    if (data.cacheUnspecifiedTokens)
      info("Cache writes estimated at five minutes", data.cacheUnspecifiedTokens.toLocaleString());
    if (data.unpricedRequests) {
      info("Unpriced requests", String(data.unpricedRequests));
      if (data.unpricedTokens) info("Unpriced tokens", data.unpricedTokens.toLocaleString());
      if (data.pricedSubtotal != null) info("Priced subtotal", displayCost(data.pricedSubtotal));
    }
  }
}

async function showTable<T>(
  socket: string,
  range: string,
  path: string,
  title: string,
  empty: string,
  headers: string[],
  row: (item: T) => string[]
): Promise<void> {
  const data = await daemonJson<T[]>(`/analytics/${path}?range=${range}`, { socket });

  console.log(`${colors.bold}${title}${colors.reset} (range: ${range})\n`);

  if (!data || data.length === 0) {
    console.log(empty);
    return;
  }

  console.log(table(headers, data.map(row)));
}

export async function runAnalyticsCommand(args: string[]): Promise<void> {
  const socket = getSocket(args);
  const range = ranges[getOption(args, "days") ?? "7"];
  if (!range) throw new Error("--days accepts 1, 7, 30 or 0 for all time.");
  const subcommand = getPositional(args, 0) ?? "overview";

  switch (subcommand) {
    case "overview":
      return showOverview(socket, range);
    case "tokens":
      return showTable<{
        model: string;
        tokens: number;
        prompt_tokens: number;
        completion_tokens: number;
        requests: number;
        costEstimate: number | null;
      }>(
        socket,
        range,
        "tokens-by-model",
        "Tokens by Model",
        "No token data available.",
        ["MODEL", "TOTAL", "PROMPT", "COMPLETION", "REQUESTS", "COST"],
        (m) => [
          m.model || "unknown",
          (m.tokens ?? 0).toLocaleString(),
          (m.prompt_tokens ?? 0).toLocaleString(),
          (m.completion_tokens ?? 0).toLocaleString(),
          String(m.requests ?? 0),
          displayCost(m.costEstimate ?? null),
        ]
      );
    case "tools":
      return showTable<{ tool: string; count: number }>(
        socket,
        range,
        "tool-usage",
        "Tool Usage",
        "No tool usage data available.",
        ["TOOL", "USES"],
        (t) => [t.tool || "-", String(t.count ?? 0)]
      );
    case "activity":
      return showTable<{
        date: string;
        user_messages: number;
        assistant_messages: number;
        total: number;
      }>(
        socket,
        range,
        "activity-timeline",
        "Activity Timeline",
        "No activity data available.",
        ["DATE", "USER", "ASSISTANT", "TOTAL"],
        (a) => [
          a.date || "-",
          String(a.user_messages ?? 0),
          String(a.assistant_messages ?? 0),
          String(a.total ?? 0),
        ]
      );
    case "sessions":
      return showTable<{ provider: string; count: number }>(
        socket,
        range,
        "sessions-by-provider",
        "Sessions by Provider",
        "No session data available.",
        ["PROVIDER", "SESSIONS"],
        (s) => [s.provider || "-", String(s.count ?? 0)]
      );
    default:
      throw new Error(
        `Unknown analytics subcommand: ${subcommand}. Use: overview, tokens, tools, activity, sessions`
      );
  }
}
