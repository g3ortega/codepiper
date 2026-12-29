import { displayCost } from "@codepiper/core/src/costEstimate";
import { Activity, DollarSign, Download, MessageSquare, Server, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ActivityTimelineChart } from "@/components/analytics/ActivityTimelineChart";
import {
  type AnalyticsReport,
  downloadAnalytics,
  loadAnalytics,
} from "@/components/analytics/analyticsReport";
import { SessionsByProviderChart } from "@/components/analytics/SessionsByProviderChart";
import { StatsCard } from "@/components/analytics/StatsCard";
import { TokensByModelChart } from "@/components/analytics/TokensByModelChart";
import { TokenUsageChart } from "@/components/analytics/TokenUsageChart";
import { ToolUsageChart } from "@/components/analytics/ToolUsageChart";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatNumber } from "@/lib/formatting";
import { getProviderInfo } from "@/lib/providerCapabilities";

export function AnalyticsPage() {
  const [filter, setFilter] = useState({ range: "7d" });
  const [report, setReport] = useState<AnalyticsReport | "loading" | "error">("loading");

  useEffect(() => {
    const controller = new AbortController();
    loadAnalytics(filter.range, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setReport(data);
      },
      () => {
        if (!controller.signal.aborted) setReport("error");
      }
    );
    return () => controller.abort();
  }, [filter]);

  function refresh(range: string) {
    setReport("loading");
    setFilter({ range });
  }

  function exportCSV() {
    if (typeof report !== "object") return;
    try {
      downloadAnalytics(report);
    } catch {
      toast.error("Could not download the CSV. Try again.");
    }
  }

  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Analytics</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Token usage, activity patterns, and session metrics
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Select value={filter.range} onValueChange={refresh}>
            <SelectTrigger
              aria-label="Time range"
              className="min-h-11 !w-36 border-border bg-muted/30"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="today">Today</SelectItem>
              <SelectItem value="7d">Last 7 days</SelectItem>
              <SelectItem value="30d">Last 30 days</SelectItem>
              <SelectItem value="all">All time</SelectItem>
            </SelectContent>
          </Select>
          <Button
            type="button"
            variant="outline"
            onClick={exportCSV}
            disabled={typeof report !== "object"}
            className="min-h-11 border-border hover:bg-accent/60"
          >
            <Download aria-hidden="true" className="h-3.5 w-3.5 mr-1.5" />
            Export CSV
          </Button>
        </div>
      </div>

      {report === "loading" ? (
        <p
          role="status"
          className="flex h-64 items-center justify-center text-sm text-muted-foreground"
        >
          Loading analytics…
        </p>
      ) : report === "error" ? (
        <div className="rounded-lg border bg-card p-5">
          <p role="alert">Could not load analytics for this range.</p>
          <Button
            type="button"
            className="mt-3 min-h-11"
            variant="outline"
            onClick={() => refresh(filter.range)}
          >
            Try again
          </Button>
        </div>
      ) : (
        <AnalyticsResults report={report} />
      )}
    </div>
  );
}

function localDateTime(time: string) {
  return new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function AnalyticsResults({ report }: { report: AnalyticsReport }) {
  const {
    overview,
    activityTimeline,
    tokensByModel,
    tokenUsage,
    toolUsage,
    sessionsByProvider,
    providers,
  } = report;
  const limitedMetricsProviderLabels = Array.from(
    new Set(
      sessionsByProvider
        .filter((row) => row.count > 0)
        .map((row) => getProviderInfo(row.provider, providers))
        .filter((provider) => provider.capabilities.metricsChannel !== "transcript")
        .map((provider) => provider.label)
    )
  );

  return (
    <>
      <div className="mb-6 grid gap-3 min-[340px]:grid-cols-2 md:gap-4 md:grid-cols-3 lg:grid-cols-5">
        <StatsCard
          title="Total Sessions"
          value={overview.sessionsCount}
          subtitle={`${overview.activeSessions} active now`}
          icon={<Server className="h-4 w-4 text-cyan-400" />}
        />
        <StatsCard
          title="Total Messages"
          value={formatNumber(overview.totalMessages)}
          subtitle="Prompts + replies"
          icon={<MessageSquare className="h-4 w-4 text-emerald-400" />}
        />
        <StatsCard
          title="Tokens Used"
          value={formatNumber(overview.inputTokens + overview.outputTokens)}
          subtitle={
            overview.cacheReadTokens > 0
              ? `${formatNumber(overview.cacheReadTokens)} cached`
              : undefined
          }
          icon={<Activity className="h-4 w-4 text-violet-400" />}
        />
        <StatsCard
          title="Cache Hit Rate"
          value={`${overview.cacheHitRate}%`}
          subtitle="Share of input read from cache"
          icon={<Zap className="h-4 w-4 text-amber-400" />}
        />
        <StatsCard
          title={
            overview.costEstimate === null && overview.pricedSubtotal != null
              ? "Priced subtotal"
              : "Estimated API cost"
          }
          value={displayCost(overview.costEstimate ?? overview.pricedSubtotal ?? null)}
          subtitle={
            overview.unpricedTokens
              ? `${formatNumber(overview.unpricedTokens)} tokens without a price`
              : overview.unpricedRequests
                ? `${overview.unpricedRequests} unpriced ${overview.unpricedRequests === 1 ? "request" : "requests"}`
                : "Standard token rates"
          }
          icon={<DollarSign className="h-4 w-4 text-emerald-400" />}
        />
      </div>

      {overview.totalTokens > 0 && (
        <div className="mb-6 rounded-lg border border-border/60 bg-muted/20 px-4 py-3 text-sm text-muted-foreground">
          {overview.costEstimate === null && (
            <p className="mb-1 text-foreground">
              See Tokens by Model for requests without prices. They count toward usage and are
              excluded from the subtotal.
            </p>
          )}
          <p>
            Estimates use the standard Claude API rates for the day of each request
            {overview.pricingDate ? `, checked on ${overview.pricingDate}` : ""}.
            {overview.cacheUnspecifiedTokens
              ? ` We used the five-minute rate for ${formatNumber(overview.cacheUnspecifiedTokens)} cache write tokens with no recorded duration.`
              : ""}{" "}
            Your plan and routing can change what you pay.
          </p>
        </div>
      )}

      {(overview.completeFrom || overview.subagentsFrom) && (
        <div className="mb-6 rounded-lg border border-border/60 bg-muted/20 px-4 py-3 text-sm text-muted-foreground">
          {overview.completeFrom && (
            <p>
              Usage is complete from {localDateTime(overview.completeFrom)}. Earlier totals omit
              deleted sessions.
            </p>
          )}
          {overview.subagentsFrom && (
            <p>
              Subagent usage is available from {localDateTime(overview.subagentsFrom)}. Each
              subagent’s tokens appear when it finishes.
            </p>
          )}
        </div>
      )}

      {limitedMetricsProviderLabels.length > 0 && (
        <div className="mb-6 rounded-lg border border-amber-500/40 bg-amber-500/5 px-4 py-3">
          <p className="text-sm text-muted-foreground">
            Token and tool data may be incomplete for {limitedMetricsProviderLabels.join(", ")}.
            These charts rely on session transcripts.
          </p>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="lg:col-span-2">
          <ActivityTimelineChart data={activityTimeline} />
        </div>

        <TokensByModelChart data={tokensByModel} />
        <ToolUsageChart data={toolUsage} />

        <div className="lg:col-span-2">
          <TokenUsageChart data={tokenUsage} />
        </div>

        <SessionsByProviderChart data={sessionsByProvider} />
      </div>
    </>
  );
}
