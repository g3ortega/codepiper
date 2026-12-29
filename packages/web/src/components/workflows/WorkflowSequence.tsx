import {
  Ban,
  CheckCircle2,
  ChevronDown,
  CircleDashed,
  Clock3,
  SkipForward,
  XCircle,
} from "lucide-react";
import { useId, useState } from "react";
import { Link } from "react-router-dom";
import type { api } from "@/lib/api";
import { formatDuration } from "@/lib/formatting";
import { cn } from "@/lib/utils";
import type { WorkflowExecution } from "@/types/api";
import { type PlannedStep, workflowPlan } from "./workflowDefinition";

type RunDetail = Awaited<ReturnType<typeof api.getWorkflowExecution>>;

export function StepTree({ steps }: { steps: PlannedStep[] }) {
  return (
    <ol className="space-y-3">
      {steps.map(({ name, kind, branches }, index) => (
        <li key={name} className="text-sm [overflow-wrap:anywhere]">
          <div className="flex gap-2.5">
            <span
              aria-hidden="true"
              className="flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full border border-border bg-muted px-1 text-xs tabular-nums"
            >
              {index + 1}
            </span>
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 leading-6">
              <bdi className="font-medium">{name}</bdi>
              <span className="text-muted-foreground">{kind}</span>
            </div>
          </div>
          {branches.map((branch) => (
            <div key={branch.label} className="ms-3 mt-2 border-s-2 border-border ps-3">
              <p className="mb-2 text-sm text-muted-foreground">{branch.label}</p>
              <StepTree steps={branch.steps} />
            </div>
          ))}
        </li>
      ))}
    </ol>
  );
}

export function WorkflowSequence({
  definition,
  title = "Planned steps",
}: {
  definition: Record<string, unknown>;
  title?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  let steps: PlannedStep[];
  try {
    steps = workflowPlan(definition.steps);
  } catch {
    return <p className="text-sm text-muted-foreground">The saved step sequence is unavailable.</p>;
  }
  return (
    <section aria-label={title} className="min-w-0">
      <h3 className="font-semibold">
        <span className="hidden min-h-11 items-center xl:flex">{title}</span>
        <button
          type="button"
          className="flex min-h-11 w-full items-center justify-between gap-2 rounded-md text-start xl:hidden"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded(!expanded)}
        >
          {title} ({steps.length})
          <ChevronDown aria-hidden="true" className={cn("h-4 w-4", expanded && "rotate-180")} />
        </button>
      </h3>
      <div id={id} className={cn("mt-4 xl:block", !expanded && "hidden")}>
        <StepTree steps={steps} />
      </div>
    </section>
  );
}

const statusIcons = {
  pending: CircleDashed,
  running: Clock3,
  completed: CheckCircle2,
  failed: XCircle,
  cancelled: Ban,
  skipped: SkipForward,
};

type Status = keyof typeof statusIcons;

export function isActiveRun(status: WorkflowExecution["status"]) {
  return status === "pending" || status === "running";
}

function RunStatus({ status }: { status: Status }) {
  const Icon = statusIcons[status] ?? CircleDashed;
  return (
    <span className="inline-flex items-center gap-1.5 text-sm font-medium capitalize">
      <Icon
        aria-hidden="true"
        className={cn(
          "h-4 w-4",
          status === "failed" && "text-destructive",
          status === "completed" && "text-emerald-500",
          status === "running" && "text-primary",
          status === "pending" && "text-amber-500"
        )}
      />
      {status}
    </span>
  );
}

function RunTime({ startedAt, completedAt }: { startedAt?: string; completedAt?: string }) {
  const start = startedAt ? Date.parse(startedAt) : NaN;
  const end = completedAt ? Date.parse(completedAt) : NaN;
  const elapsed = end - start;
  if (!(Number.isFinite(start) || Number.isFinite(end))) return null;
  return (
    <span className="text-sm tabular-nums text-muted-foreground">
      {Number.isFinite(start) ? (
        <time dateTime={startedAt}>Started {new Date(start).toLocaleString()}</time>
      ) : (
        <time dateTime={completedAt}>Ended {new Date(end).toLocaleString()}</time>
      )}
      {elapsed >= 0 && ` · ${elapsed < 1000 ? `${elapsed} ms` : formatDuration(elapsed)}`}
    </span>
  );
}

export function RunTimeline({ execution, steps }: RunDetail) {
  const message = execution.errorMessage ?? execution.error;
  return (
    <div className="space-y-4 [overflow-wrap:anywhere]">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1" role="status">
          <RunStatus status={execution.status} />
          <RunTime startedAt={execution.startedAt} completedAt={execution.completedAt} />
        </div>
        <p className="font-mono text-xs text-muted-foreground">{execution.id}</p>
        {message && <p className="whitespace-pre-wrap text-sm font-medium">{message}</p>}
      </div>
      {steps.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {isActiveRun(execution.status)
            ? "Waiting for the first step…"
            : "No steps were recorded for this run."}
        </p>
      ) : (
        <ol aria-label="Recorded steps" className="space-y-0">
          {steps.map((step, index) => (
            <li key={step.id} className="group relative flex gap-3 pb-5 last:pb-0">
              <span
                aria-hidden="true"
                className="absolute start-3.5 top-7 bottom-0 border-s border-border group-last:hidden"
              />
              <span
                aria-hidden="true"
                className="relative flex h-7 min-w-7 shrink-0 items-center justify-center rounded-full border border-border bg-muted px-1 text-xs tabular-nums"
              >
                {index + 1}
              </span>
              <div className="min-w-0 flex-1 pt-0.5">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  <bdi className="font-medium">{step.stepName}</bdi>
                  <RunStatus status={step.status} />
                </div>
                <RunTime startedAt={step.startedAt} completedAt={step.completedAt} />
                {step.errorMessage && (
                  <p className="mt-1 whitespace-pre-wrap text-sm">{step.errorMessage}</p>
                )}
                {step.sessionId && (
                  <Link
                    className="flex min-h-11 items-center text-sm text-primary underline underline-offset-4"
                    to={`/sessions/${encodeURIComponent(step.sessionId)}`}
                    aria-label={`Open session for ${step.stepName}`}
                  >
                    Open session
                  </Link>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
