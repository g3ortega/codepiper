import type { ParallelGroup, ParallelLaunch } from "@codepiper/core/src/parallel";
import { CopyPlus, Download, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSessionNavigation } from "@/components/layout/SessionNavigation";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { FileComparison } from "./FileComparison";
import { warningStyle } from "./LaunchForm";
import { RunCard } from "./RunCard";
import { RunTask } from "./RunTask";
import { runSlots } from "./runSlots";
import { useComparisonRequest } from "./useComparisonRequest";

export interface RunSnapshot {
  group: ParallelGroup;
  revision: number;
  stale: boolean;
}

export function RunReview({
  id,
  launch,
  onReuse,
  onSnapshot,
  onMissing,
}: {
  id: string;
  launch?: ParallelLaunch;
  onReuse: () => void;
  onSnapshot: (snapshot: RunSnapshot) => void;
  onMissing: (id: string) => void;
}) {
  const {
    beginRead,
    refresh: refreshSessions,
    error: sessionError,
    tmuxUnavailable,
  } = useSessionNavigation();
  const load = useCallback(
    async (signal: AbortSignal) => {
      const revision = beginRead();
      return { revision, group: await api.compareParallel(id, signal) };
    },
    [beginRead, id]
  );
  const { data: snapshot, error, missing, loading, refresh } = useComparisonRequest(load);
  const run = snapshot?.group;
  const [downloading, setDownloading] = useState(false);
  const [reportError, setReportError] = useState("");
  const attempts = useRef(0);
  useEffect(() => {
    if (missing) onMissing(id);
    else if (snapshot) onSnapshot({ ...snapshot, stale: !!error });
  }, [id, missing, snapshot, error, onMissing, onSnapshot]);
  const starting = run?.slots?.some((slot) => slot.state === "starting");
  useEffect(() => {
    if (!starting || loading || error || attempts.current >= 6) return;
    const timer = setTimeout(() => {
      attempts.current++;
      refresh();
    }, 2500);
    return () => clearTimeout(timer);
  }, [starting, loading, error, refresh]);
  async function download() {
    setDownloading(true);
    setReportError("");
    try {
      const blob = await api.parallelReport(id);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `codepiper-${id.slice(0, 12)}.zip`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (err) {
      setReportError(err instanceof Error ? err.message : "Download failed.");
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="break-words text-xl font-bold tracking-tight">
            {run?.label ?? "Compare worktrees"}
          </h2>
          {run && <p className="mt-1 break-all text-sm text-muted-foreground">{run.repoRoot}</p>}
          {run && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <code title={run.baseCommit} className="rounded border bg-card px-1.5 py-1">
                Base {run.baseCommit.slice(0, 10)}
              </code>
              <span>Checked at {new Date(run.capturedAt).toLocaleTimeString()}</span>
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {run && snapshot && (
            <RunTask
              members={run.members}
              revision={snapshot.revision}
              stale={!!error || loading}
            />
          )}
          <Button
            variant="outline"
            className="gap-2"
            disabled={!run || !!starting}
            onClick={onReuse}
          >
            <CopyPlus size={15} aria-hidden /> Reuse setup
          </Button>
          <Button
            variant="outline"
            className="gap-2"
            disabled={loading}
            onClick={() => {
              attempts.current = 0;
              void refreshSessions();
              refresh();
            }}
          >
            <RefreshCw
              size={15}
              aria-hidden
              className={loading ? "motion-safe:animate-spin" : ""}
            />
            {loading ? "Reading…" : "Refresh"}
          </Button>
          <Button
            variant="outline"
            className="gap-2"
            onClick={download}
            disabled={!run || downloading}
          >
            <Download aria-hidden size={15} />
            {downloading ? "Preparing…" : "Report ZIP"}
          </Button>
        </div>
      </div>
      {error && (
        <p className={warningStyle} role="alert">
          {error} {run && "Showing the previous comparison."}
          {missing && " Choose another run or start a new one."}
        </p>
      )}
      {run && (sessionError || tmuxUnavailable) && (
        <p className={warningStyle} role="status">
          Couldn’t verify all terminal statuses. Refresh to check again.
        </p>
      )}
      {reportError && (
        <p className={warningStyle} role="alert">
          {reportError}
        </p>
      )}
      {snapshot && run && (
        <>
          {run.providers.length > run.members.length && (
            <p role="status" className={warningStyle}>
              {run.members.length
                ? `Showing ${run.members.length} of ${run.providers.length} terminals with session history.`
                : "No terminal sessions are on record for this run."}{" "}
              {starting
                ? attempts.current < 6
                  ? "Checking startup progress…"
                  : "Refresh to check again."
                : "Inspect each result before starting another run."}
            </p>
          )}
          <div
            className={cn(
              "grid gap-3 sm:grid-cols-2",
              run.providers.length === 3
                ? "xl:grid-cols-3"
                : run.providers.length === 4 && "2xl:grid-cols-4"
            )}
          >
            {runSlots(run, launch).map((slot) => (
              <RunCard
                key={slot.index}
                slot={slot}
                model={run.models?.[slot.index]}
                member={run.members.find((item) => item.index === slot.index)}
                retained={run.retained?.find((item) => item.index === slot.index)}
                base={run.baseCommit}
                revision={snapshot.revision}
              />
            ))}
          </div>
          <FileComparison run={run} />
          <p className="text-xs leading-relaxed text-muted-foreground">
            Refresh to see the latest edits. The ZIP takes a fresh snapshot of filenames and counts,
            excluding source text and terminal history. Worktrees stay on disk after the session
            history expires.
          </p>
        </>
      )}
    </div>
  );
}
