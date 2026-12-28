import type { ParallelCandidate } from "@codepiper/core/src/parallel";
import { Download, GitBranch, GitCommitHorizontal, RefreshCw, SquareTerminal } from "lucide-react";
import { useCallback, useState } from "react";
import { Link } from "react-router-dom";
import { useSessionNavigation } from "@/components/layout/SessionNavigation";
import { statusLabels } from "@/components/layout/sessionOrder";
import { ProviderBadge } from "@/components/sessions/ProviderBadge";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { letter } from "./changeSet";
import { FileComparison } from "./FileComparison";
import { warningStyle } from "./LaunchForm";
import { useComparisonRequest } from "./useComparisonRequest";

const linkStyle =
  "inline-flex min-h-10 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring";

function Candidate({ item, base }: { item: ParallelCandidate; base: string }) {
  const { sessions } = useSessionNavigation();
  const status = sessions.find((session) => session.id === item.id)?.status ?? item.status;
  const stopped = status === "STOPPED" || status === "CRASHED";
  const changed = item.currentBranch && item.currentBranch !== item.branch;
  const link = `/sessions/${item.id}`;
  const name = letter(item.index);
  const added = item.files.reduce((sum, file) => sum + file.additions, 0);
  const deleted = item.files.reduce((sum, file) => sum + file.deletions, 0);
  return (
    <article
      aria-label={`Terminal ${name}`}
      className="flex min-w-0 flex-col rounded-xl border bg-card"
    >
      <div className="flex flex-wrap items-center gap-2 p-4 pb-2">
        <span className="grid size-7 place-items-center rounded-md border bg-muted font-mono text-xs font-semibold">
          {name}
        </span>
        <ProviderBadge provider={item.provider} />
        <span
          className={cn(
            "ml-auto text-xs",
            status.startsWith("NEEDS_")
              ? "text-amber-700 dark:text-amber-300"
              : "text-muted-foreground"
          )}
        >
          {statusLabels[status]}
        </span>
      </div>
      <div className="flex flex-1 flex-col gap-2 px-4 py-2">
        <span className="break-all font-mono text-xs">{item.currentBranch ?? item.branch}</span>
        {changed && <p className={warningStyle}>Branch changed from {item.branch}</p>}
        {item.error ? (
          <p className={warningStyle}>{item.error}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3 text-sm tabular-nums">
              <span>{item.files.length} tracked</span>
              <span className="text-emerald-700 dark:text-emerald-400">+{added}</span>
              <span className="text-rose-700 dark:text-rose-400">−{deleted}</span>
              {item.untracked.length > 0 && (
                <span className="text-muted-foreground">{item.untracked.length} new</span>
              )}
            </div>
            <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer py-1">Checkout path</summary>
              <code className="block select-all break-all py-1">{item.cwd}</code>
            </details>
          </>
        )}
      </div>
      <div className="mt-1 flex flex-wrap border-t p-1">
        <Link to={`${link}/terminal`} className={cn(linkStyle, "text-foreground")}>
          <SquareTerminal aria-hidden size={14} />
          {stopped ? "History" : "Terminal"}
        </Link>
        {!item.error && (
          <>
            <Link className={linkStyle} to={`${link}/git`}>
              <GitBranch aria-hidden size={14} />
              Working changes
            </Link>
            {item.head !== base && (
              <Link className={linkStyle} to={`${link}/git?base=${base}`}>
                <GitCommitHorizontal aria-hidden size={14} />
                Review commits
              </Link>
            )}
          </>
        )}
      </div>
    </article>
  );
}

export function RunReview({ id }: { id: string }) {
  const load = useCallback((signal: AbortSignal) => api.compareParallel(id, signal), [id]);
  const { data: run, error, loading, refresh } = useComparisonRequest(load);
  const [downloading, setDownloading] = useState(false);
  const [reportError, setReportError] = useState("");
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
              <span>Files read at {new Date(run.capturedAt).toLocaleTimeString()}</span>
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" className="gap-2" disabled={loading} onClick={refresh}>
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
        </p>
      )}
      {reportError && (
        <p className={warningStyle} role="alert">
          {reportError}
        </p>
      )}
      {run && (
        <>
          {run.providers.length > run.members.length && (
            <p role="status" className={warningStyle}>
              Showing {run.members.length} of {run.providers.length} terminals. Some launches failed
              or their session history expired.
            </p>
          )}
          <div
            className={cn(
              "grid gap-3 sm:grid-cols-2",
              run.members.length === 3
                ? "xl:grid-cols-3"
                : run.members.length === 4 && "2xl:grid-cols-4"
            )}
          >
            {run.members.map((member) => (
              <Candidate key={member.id} item={member} base={run.baseCommit} />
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
