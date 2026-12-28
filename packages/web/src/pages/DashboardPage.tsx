import { Activity, ArrowUpRight, GitFork, MessageSquare, Monitor, Pin, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useSessionNavigation } from "@/components/layout/SessionNavigation";
import { sessionPath, statusLabels } from "@/components/layout/sessionOrder";
import { Badge } from "@/components/ui/badge";
import { formatNumber } from "@/lib/formatting";
import { getProviderPresentation } from "@/lib/providerPresentation";
import { formatRelativeTime, getStatusColor, isActiveSession, needsAttention } from "@/lib/utils";

interface OverviewStats {
  sessionsCount: number;
  activeSessions: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalMessages: number;
  cacheHitRate: number;
}

const statCards = [
  {
    key: "active",
    label: "Active",
    icon: Monitor,
    gradient: "from-cyan-500/20 to-cyan-600/5",
    iconColor: "text-cyan-400",
    borderGlow: "shadow-[inset_0_1px_0_0_rgba(6,182,212,0.1)]",
  },
  {
    key: "messages",
    label: "Messages",
    icon: MessageSquare,
    gradient: "from-emerald-500/20 to-emerald-600/5",
    iconColor: "text-emerald-400",
    borderGlow: "shadow-[inset_0_1px_0_0_rgba(16,185,129,0.1)]",
  },
  {
    key: "tokens",
    label: "Tokens",
    icon: Activity,
    gradient: "from-violet-500/20 to-violet-600/5",
    iconColor: "text-violet-400",
    borderGlow: "shadow-[inset_0_1px_0_0_rgba(139,92,246,0.1)]",
  },
  {
    key: "cache",
    label: "Cache",
    icon: Zap,
    gradient: "from-amber-500/20 to-amber-600/5",
    iconColor: "text-amber-400",
    borderGlow: "shadow-[inset_0_1px_0_0_rgba(245,158,11,0.1)]",
  },
];

function DashboardPage() {
  const { sessions, live, names, pins, loading, error, refresh } = useSessionNavigation();
  const [stats, setStats] = useState<OverviewStats | null>(null);

  const loadStats = useCallback(async () => {
    try {
      const res = await fetch("/api/analytics/overview?range=today");
      if (res.ok) {
        setStats(await res.json());
      }
    } catch {
      // Analytics may not have data yet
    }
  }, []);

  useEffect(() => {
    loadStats();
  }, [loadStats]);

  const recentSessions = useMemo(() => {
    if (live.length >= 5) return live.slice(0, 5);
    const saved = sessions
      .filter((session) => !isActiveSession(session))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    return [...live, ...saved.slice(0, 5 - live.length)];
  }, [live, sessions]);

  const getStatValue = (key: string) => {
    switch (key) {
      case "active":
        return loading || error ? "—" : live.length.toString();
      case "messages":
        return formatNumber(stats?.totalMessages ?? 0);
      case "tokens":
        return formatNumber(
          stats?.inputTokens != null
            ? stats.inputTokens + stats.outputTokens
            : (stats?.totalTokens ?? 0)
        );
      case "cache":
        return `${stats?.cacheHitRate ?? 0}%`;
      default:
        return "0";
    }
  };

  const getStatSubtitle = (key: string) => {
    switch (key) {
      case "active":
        return loading || error ? undefined : `${sessions.length} total`;
      case "messages":
        return "User + assistant";
      case "tokens":
        return stats?.cacheReadTokens ? `${formatNumber(stats.cacheReadTokens)} cached` : undefined;
      default:
        return undefined;
    }
  };

  const getStatusVariant = (
    status: string
  ): "default" | "secondary" | "destructive" | "outline" | "success" | "warning" => {
    const color = getStatusColor(status);
    switch (color) {
      case "green":
        return "success";
      case "yellow":
        return "warning";
      case "red":
        return "destructive";
      default:
        return "secondary";
    }
  };

  return (
    <div className="p-4 md:p-8">
      <div className="max-w-7xl mx-auto">
        {/* Header */}
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 md:mb-8">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Dashboard</h1>
            <p className="text-sm text-muted-foreground mt-1">
              Monitor your active sessions and system metrics
            </p>
          </div>
          <Link
            to="/parallel"
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <GitFork aria-hidden="true" className="size-[18px] shrink-0" />
            Parallel sessions
          </Link>
        </div>

        {/* Stats Grid — 2 cols on mobile, 4 on desktop */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4 mb-6 md:mb-8">
          {statCards.map((card) => {
            const subtitle = getStatSubtitle(card.key);
            return (
              <div
                key={card.key}
                className={`relative rounded-xl border border-border bg-gradient-to-b ${card.gradient} backdrop-blur-sm p-4 md:p-5 ${card.borderGlow}`}
              >
                <div className="flex items-center justify-between mb-2 md:mb-3">
                  <span className="text-[10px] md:text-xs font-medium text-muted-foreground uppercase tracking-wider">
                    {card.label}
                  </span>
                  <card.icon className={`h-3.5 w-3.5 md:h-4 md:w-4 ${card.iconColor}`} />
                </div>
                <div className="text-2xl md:text-3xl font-bold tracking-tight">
                  {getStatValue(card.key)}
                </div>
                {subtitle && (
                  <div className="text-[10px] md:text-xs text-muted-foreground mt-1">
                    {subtitle}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <section className="overflow-hidden rounded-xl border border-border bg-card backdrop-blur-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 md:px-6">
            <h2 className="text-sm font-semibold tracking-wide">Sessions</h2>
            <Link
              to="/sessions"
              className="flex min-h-[44px] items-center gap-1 rounded text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              View all <ArrowUpRight aria-hidden="true" className="size-4" />
            </Link>
          </div>
          {error ? (
            <div role="alert" className="p-6 text-center text-sm">
              Couldn’t load sessions.
              <button
                type="button"
                className="ml-2 min-h-[44px] underline"
                onClick={() => void refresh()}
              >
                Try again
              </button>
            </div>
          ) : loading && !recentSessions.length ? (
            <p role="status" className="p-6 text-center text-sm text-muted-foreground">
              Loading sessions…
            </p>
          ) : !recentSessions.length ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              <Monitor aria-hidden="true" className="mx-auto mb-3 size-8" />
              <p>No sessions yet</p>
              <Link
                to="/sessions"
                className="inline-flex min-h-[44px] items-center text-foreground underline"
              >
                Go to Sessions to start one
              </Link>
            </div>
          ) : (
            <ul aria-label="Session overview">
              {recentSessions.map((session) => (
                <li key={session.id} className="border-b border-border/60 last:border-0">
                  <Link
                    to={sessionPath(session)}
                    className="flex flex-wrap items-center gap-2 px-4 py-3 hover:bg-accent/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring md:px-6 md:py-3.5"
                  >
                    <div className="min-w-0 flex-1 basis-32">
                      <div className="flex items-center gap-2">
                        {pins.has(session.id) && isActiveSession(session) && (
                          <Pin
                            aria-label="Pinned"
                            className="size-[14px] shrink-0 fill-current text-primary"
                          />
                        )}
                        <bdi className="truncate text-sm font-medium">{names.get(session.id)}</bdi>
                      </div>
                      <p className="mt-1 truncate text-xs text-muted-foreground">
                        {getProviderPresentation(session.provider).label} ·{" "}
                        <span className="font-mono">{session.id.slice(0, 8)}</span>
                      </p>
                    </div>
                    <Badge
                      variant={
                        needsAttention(session) ? "warning" : getStatusVariant(session.status)
                      }
                    >
                      {statusLabels[session.status]}
                    </Badge>
                    <span className="hidden w-24 text-right text-xs text-muted-foreground sm:inline">
                      {formatRelativeTime(session.updatedAt)}
                    </span>
                    <ArrowUpRight
                      aria-hidden="true"
                      className="hidden size-4 text-muted-foreground sm:inline"
                    />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

export default DashboardPage;
