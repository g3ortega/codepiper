import type { ParallelGroup } from "@codepiper/core/src/parallel";
import { GitCommitHorizontal, GitFork } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { statusLabels } from "@/components/layout/sessionOrder";
import { LaunchReference } from "@/components/sessions/LaunchReference";
import { ProviderBadge } from "@/components/sessions/ProviderBadge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { letter } from "./changeSet";
import { outcomes, runProgress } from "./runSlots";

export interface RecoveryProps {
  launchId?: string;
  onChoose: (id: string) => void;
  onCheckHistory: () => void;
  groups?: ParallelGroup[];
  checkingHistory: boolean;
  historyError: string;
}

export function LaunchRecovery({
  launchId,
  error,
  groups,
  checkingHistory,
  historyError,
  onChoose,
  onCheckHistory,
  onReset,
}: RecoveryProps & { error: string; onReset: () => void }) {
  const [checked, setChecked] = useState(false);
  const recovery = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!checkingHistory) recovery.current?.focus();
  }, [checkingHistory]);
  return (
    <div
      tabIndex={-1}
      ref={recovery}
      className="space-y-3 border-b bg-muted/30 p-5 outline-offset-[-3px] focus-visible:outline-ring sm:p-7"
    >
      <p role="alert" className="text-sm font-medium text-amber-800 dark:text-amber-300">
        {error ||
          "This launch may already be running. Check your history before starting another run."}
      </p>
      {launchId && <LaunchReference key={launchId} id={launchId} />}
      <Button
        type="button"
        variant="outline"
        disabled={checkingHistory}
        onClick={() => {
          setChecked(true);
          onCheckHistory();
        }}
      >
        {checkingHistory ? "Reading runs…" : "Check run history"}
      </Button>
      {checked && !checkingHistory && !historyError && (
        <div className="space-y-2">
          <p role="status" className="text-sm">
            {groups?.length
              ? "Most recent runs on this host"
              : "No runs found yet. Check again if the daemon is still starting terminals."}
          </p>
          {!!groups?.length && (
            <p className="text-sm text-muted-foreground">
              No exact match yet. Older daemons may omit launch references.
            </p>
          )}
          <ul className="divide-y">
            {groups?.slice(0, 4).map((group) => (
              <li key={group.id}>
                <button
                  type="button"
                  className="min-h-11 break-all text-left text-sm text-primary underline"
                  onClick={() => onChoose(group.id)}
                >
                  {group.label} · {group.id.slice(0, 8)} ·{" "}
                  {new Date(group.createdAt).toLocaleString()}
                </button>
              </li>
            ))}
          </ul>
          <Button
            type="button"
            variant="outline"
            className="h-auto min-h-11 whitespace-normal"
            onClick={onReset}
          >
            I checked history. Enable a new launch
          </Button>
        </div>
      )}
    </div>
  );
}

export function RecoveredRun({
  run,
  onChoose,
}: {
  run: ParallelGroup;
  onChoose: (id: string) => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const progress = runProgress(run);
  useEffect(() => {
    title.current?.focus();
  }, []);
  return (
    <section
      aria-labelledby="recovered-title"
      className="mx-auto max-w-2xl overflow-hidden rounded-xl border bg-card shadow-sm md:mt-12"
    >
      <div className="space-y-3 px-5 py-6 sm:px-7">
        <p className="flex items-center gap-2 text-sm font-medium text-primary">
          <GitFork size={16} aria-hidden /> Found your launch
        </p>
        <h2
          id="recovered-title"
          tabIndex={-1}
          ref={title}
          className="break-words text-2xl font-bold tracking-tight outline-none"
        >
          {run.label}
        </h2>
        <p className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
          <span>
            Run <code>{run.id.slice(0, 8)}</code>
          </span>
          <span className="flex items-center gap-1">
            <GitCommitHorizontal size={16} aria-hidden /> Base{" "}
            <code>{run.baseCommit.slice(0, 8)}</code>
          </span>
          <time dateTime={run.createdAt}>{new Date(run.createdAt).toLocaleString()}</time>
        </p>
        <p className="break-all font-mono text-xs text-muted-foreground">{run.repoRoot}</p>
        {run.launchId && <LaunchReference key={run.launchId} id={run.launchId} />}
      </div>
      <div className="border-y bg-muted/20 px-5 py-4 sm:px-7">
        <p
          className={cn(
            "mb-2 text-sm font-medium",
            progress.attention && "text-amber-800 dark:text-amber-300"
          )}
        >
          {progress.text}
        </p>
        <ol aria-label="Recorded terminals" className="divide-y">
          {run.providers.map((provider, index) => {
            const slot = run.slots?.find((s) => s.index === index);
            const member = run.members.find((m) => m.index === index);
            return (
              <li
                key={letter(index)}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3 text-sm"
              >
                <span className="inline-grid size-7 place-items-center rounded-md border bg-card text-xs font-medium">
                  {letter(index)}
                </span>
                <ProviderBadge provider={provider} compact />
                <span className="ml-auto">
                  {member ? statusLabels[member.status] : outcomes[slot?.state ?? "unknown"]}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-4 p-5 sm:px-7">
        <p className="min-w-0 flex-1 basis-56 text-sm text-muted-foreground">
          {progress.attention
            ? "Inspect the checkouts before trying again. A failed start can leave work on disk."
            : "This run matches your launch reference. The lookup started no additional terminals."}
        </p>
        <Button type="button" className="min-h-11 max-sm:w-full" onClick={() => onChoose(run.id)}>
          Open recovered run
        </Button>
      </div>
    </section>
  );
}
