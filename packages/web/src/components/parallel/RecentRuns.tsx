import type { ParallelGroup } from "@codepiper/core/src/parallel";
import { ArrowRight, GitFork, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { Link } from "react-router-dom";
import { useSessionNavigation } from "@/components/layout/SessionNavigation";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useLaunchCheck } from "@/lib/hooks/useLaunchCheck";
import { cn, formatRelativeTime } from "@/lib/utils";
import { runProgress, type StatusReadings } from "./runSlots";

function RunLink({
  run,
  statuses,
  revision,
}: {
  run: ParallelGroup;
  statuses: StatusReadings;
  revision: number;
}) {
  const { text, attention } = runProgress(run, statuses, revision);
  return (
    <li>
      <Link
        to={`/parallel?run=${encodeURIComponent(run.id)}`}
        className="group flex min-w-0 items-center justify-between gap-3 p-4 hover:bg-accent/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-5"
      >
        <span className="min-w-0">
          <bdi className="block truncate text-sm font-semibold">{run.label}</bdi>
          <span className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            <span className={cn(attention && "font-medium text-amber-800 dark:text-amber-300")}>
              {text}
            </span>
            <span>{formatRelativeTime(run.createdAt)}</span>
          </span>
          <span className="mt-1 block truncate font-mono text-[11px] text-muted-foreground">
            {run.repoRoot}
          </span>
        </span>
        <ArrowRight
          size={15}
          className="shrink-0 text-muted-foreground group-hover:text-primary"
          aria-hidden
        />
      </Link>
    </li>
  );
}

export function RecentRuns() {
  const { sessions, loading, statuses, beginRead, refresh } = useSessionNavigation();
  const history = useCallback(
    async (signal: AbortSignal) => {
      const revision = beginRead();
      const { groups } = await api.parallelGroups(signal);
      return { groups: groups.slice(0, 3), revision };
    },
    [beginRead]
  );
  const { data, failed, retry, pending } = useLaunchCheck(history);
  const ids = useMemo(
    () =>
      sessions
        .filter((s) => s.metadata?.parallel)
        .map((s) => s.id)
        .sort()
        .join("|"),
    [sessions]
  );
  const last = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (loading) return;
    const previous = last.current;
    last.current = ids;
    if (previous === undefined || previous === ids) return;
    const timer = setTimeout(retry, 350);
    return () => clearTimeout(timer);
  }, [ids, loading, retry]);
  const hasRuns = !!data?.groups.length;
  return (
    <section
      className="min-w-0 self-start overflow-hidden rounded-xl border bg-card"
      aria-labelledby="recent-runs-title"
    >
      <header className="flex flex-wrap items-center justify-between gap-1 border-b px-4 py-3 sm:px-5">
        <h2
          id="recent-runs-title"
          className="flex min-h-11 items-center gap-2 text-base font-semibold"
        >
          <GitFork size={18} aria-hidden />
          {hasRuns || pending || failed ? "Recent runs" : "Compare approaches"}
        </h2>
        {(hasRuns || failed) && (
          <Button
            type="button"
            variant="ghost"
            className="gap-2 px-2 text-xs"
            onClick={() => {
              void refresh();
              retry();
            }}
          >
            <RefreshCw size={14} aria-hidden /> {failed ? "Retry" : "Refresh runs"}
          </Button>
        )}
      </header>
      {pending ? (
        <p role="status" className="p-5 text-sm text-muted-foreground">
          Loading run history…
        </p>
      ) : failed ? (
        <p role="status" className="p-5 text-sm">
          Couldn’t load run history.
        </p>
      ) : hasRuns ? (
        <ul aria-label="Recent parallel runs" className="divide-y">
          {data.groups.map((run) => (
            <RunLink key={run.id} run={run} statuses={statuses} revision={data.revision} />
          ))}
        </ul>
      ) : (
        <div className="space-y-3 px-5 pt-5 text-sm leading-6">
          <p>
            Start two to four terminals from the same Git commit. Each gets its own branch and
            checkout.
          </p>
          <p className="text-muted-foreground">
            Review changes side by side before deciding what to keep. Your original working
            directory stays untouched.
          </p>
        </div>
      )}
      <div className={cn("p-4 sm:px-5", hasRuns && "border-t")}>
        <Link
          to="/parallel"
          className="flex min-h-11 items-center justify-center gap-2 rounded-lg border border-input bg-background px-3 py-2 text-sm font-semibold hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
        >
          Parallel sessions <ArrowRight size={15} aria-hidden />
        </Link>
      </div>
    </section>
  );
}
