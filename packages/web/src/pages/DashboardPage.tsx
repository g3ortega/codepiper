import {
  ArrowRight,
  ArrowUpRight,
  ChartNoAxesColumn,
  GitPullRequest,
  Pin,
  SquareTerminal,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useReviewSummaries } from "@/components/git/ReviewDraftProvider";
import { useSessionNavigation } from "@/components/layout/SessionNavigation";
import { sessionPath, statusLabels } from "@/components/layout/sessionOrder";
import { RecentRuns } from "@/components/parallel/RecentRuns";
import { CreateSessionDialog } from "@/components/sessions/CreateSessionDialog";
import { FirstSession } from "@/components/sessions/FirstSession";
import { SessionFeedWarning } from "@/components/sessions/SessionFeedWarning";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatNumber } from "@/lib/formatting";
import { useLaunchCheck } from "@/lib/hooks/useLaunchCheck";
import { getProviderPresentation } from "@/lib/providerPresentation";
import {
  cn,
  formatRelativeTime,
  getStatusColor,
  isActiveSession,
  needsAttention,
} from "@/lib/utils";
import type { Session } from "@/types/api";

const card = "min-w-0 overflow-hidden rounded-xl border bg-card";
const header =
  "flex min-h-[69px] flex-wrap items-center justify-between gap-2 border-b px-4 py-3 sm:px-5";
const iconLink =
  "inline-flex min-h-11 items-center gap-1 rounded text-sm font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring";
const row =
  "flex min-w-0 flex-wrap items-center gap-3 px-4 py-3 hover:bg-accent/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-5";

function badge(status: Session["status"]) {
  if (getStatusColor(status) === "red") return "destructive";
  if (getStatusColor(status) === "green") return "success";
  return "secondary";
}

function SessionOverview() {
  const { sessions, live, names, pins } = useSessionNavigation();
  const recent = useMemo(() => {
    if (live.length >= 5) return live.slice(0, 5);
    const saved = sessions
      .filter((s) => !isActiveSession(s))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    return [...live, ...saved.slice(0, 5 - live.length)];
  }, [sessions, live]);
  return (
    <section className={card}>
      <header className={header}>
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <SquareTerminal size={18} aria-hidden /> Sessions
        </h2>
        <Link to="/sessions" className={iconLink}>
          View all <ArrowUpRight size={15} aria-hidden />
        </Link>
      </header>
      <ul aria-label="Session overview" className="divide-y">
        {recent.map((session) => {
          const { label, icon: Icon, className } = getProviderPresentation(session.provider);
          const active = isActiveSession(session);
          return (
            <li key={session.id}>
              <Link to={sessionPath(session)} className={row}>
                <span
                  className={cn(
                    "grid size-9 place-items-center rounded-lg border max-sm:hidden",
                    className
                  )}
                >
                  <Icon size={16} aria-hidden />
                </span>
                <div className="min-w-0 flex-1 basis-28">
                  <div className="flex items-center gap-2">
                    {pins.has(session.id) && active && (
                      <Pin
                        aria-label="Pinned"
                        className="size-3.5 shrink-0 fill-current text-primary"
                      />
                    )}
                    <bdi className="truncate text-sm font-medium">{names.get(session.id)}</bdi>
                  </div>
                  <p className="mt-1 truncate text-xs text-muted-foreground">
                    {label} · <span className="font-mono">{session.id.slice(0, 8)}</span>
                  </p>
                </div>
                <Badge variant={needsAttention(session) ? "warning" : badge(session.status)}>
                  {statusLabels[session.status]}
                </Badge>
                <span className="hidden w-24 text-right text-xs text-muted-foreground lg:inline">
                  {formatRelativeTime(session.updatedAt)}
                </span>
                <ArrowUpRight
                  aria-hidden
                  className="hidden size-4 text-muted-foreground sm:inline"
                />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function ReviewsInProgress() {
  const { names } = useSessionNavigation();
  const reviews = useReviewSummaries();
  if (!reviews.length) return null;
  return (
    <section className={card}>
      <div className={header}>
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <GitPullRequest size={18} aria-hidden /> Reviews in progress
        </h2>
        <span className="text-xs text-muted-foreground">
          Only in this tab until reload or sign-out
        </span>
      </div>
      <ul className="divide-y">
        {reviews.map(({ sessionId, noteCount, reviewedCount, hasDraft }) => (
          <li key={sessionId}>
            <Link className={row} to={`/sessions/${encodeURIComponent(sessionId)}/git`}>
              <div className="min-w-0 flex-1 basis-32">
                <bdi className="block truncate text-sm font-medium">{names.get(sessionId)}</bdi>
                <p className="mt-1 text-xs text-muted-foreground">
                  {[
                    hasDraft && "Unfinished note",
                    noteCount > 0 && `${noteCount} saved ${noteCount === 1 ? "note" : "notes"}`,
                    reviewedCount > 0 &&
                      `${reviewedCount} ${reviewedCount === 1 ? "mark" : "marks"} to recheck`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <span className="flex items-center gap-1 text-sm font-medium text-primary">
                Continue review <ArrowRight size={14} aria-hidden />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

async function readUsage(signal: AbortSignal) {
  const response = await fetch("/api/analytics/overview?range=today", {
    signal,
    cache: "no-store",
  });
  if (!response.ok) throw new Error();
  const stats = await response.json();
  const { totalMessages, inputTokens, outputTokens, cacheHitRate } = stats;
  const tokens =
    Number.isFinite(inputTokens) && Number.isFinite(outputTokens)
      ? inputTokens + outputTokens
      : stats.totalTokens;
  if (!(Number.isFinite(totalMessages) && Number.isFinite(tokens))) throw new Error();
  return { tokens, totalMessages, cacheHitRate };
}

function UsageToday() {
  const { data, failed, pending, retry } = useLaunchCheck(readUsage);
  return (
    <section
      className={cn(
        card,
        "flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 sm:px-5"
      )}
    >
      <div className="space-y-1">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <ChartNoAxesColumn size={16} aria-hidden /> Transcript usage today
        </h2>
        <div className="text-xs leading-5 text-muted-foreground">
          {pending ? (
            "Loading usage…"
          ) : failed ? (
            "Usage is unavailable."
          ) : data && (data.tokens || data.totalMessages) ? (
            <p>
              {formatNumber(data.totalMessages)} messages · {formatNumber(data.tokens)} tokens
              {Number.isFinite(data.cacheHitRate) ? ` · ${data.cacheHitRate}% cache hit rate` : ""}
            </p>
          ) : (
            "No transcript usage recorded. Some providers don’t report it."
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {failed && (
          <Button type="button" variant="outline" onClick={retry}>
            Retry usage
          </Button>
        )}
        <Link to="/analytics" className={iconLink}>
          Analytics <ArrowUpRight size={15} aria-hidden />
        </Link>
      </div>
    </section>
  );
}

export default function DashboardPage() {
  const { sessions, live, waiting, loading, error } = useSessionNavigation();
  const [opener, setOpener] = useState<"first" | "returning">();
  const first = opener ? opener === "first" : !(sessions.length || loading || error);
  const blocked = !(opener || sessions.length) && (loading || error);
  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 md:space-y-7 md:p-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight md:text-3xl">Dashboard</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {first
              ? "Choose a tool to open a project on the CodePiper machine."
              : error
                ? "Session status unavailable."
                : blocked
                  ? "Loading sessions…"
                  : `${live.length} active · ${waiting.length} waiting for you · ${sessions.length} total`}
          </p>
        </div>
        {!(blocked || first) && (
          <CreateSessionDialog onOpenChange={(open) => setOpener(open ? "returning" : undefined)} />
        )}
      </header>
      <SessionFeedWarning />
      <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,1.7fr)_minmax(18rem,1fr)]">
        <div className="min-w-0 space-y-5">
          {first ? (
            <FirstSession onOpenChange={(open) => setOpener(open ? "first" : undefined)} />
          ) : (
            !blocked && (
              <>
                <ReviewsInProgress />
                <SessionOverview />
                <UsageToday />
              </>
            )
          )}
        </div>
        <RecentRuns />
      </div>
    </div>
  );
}
