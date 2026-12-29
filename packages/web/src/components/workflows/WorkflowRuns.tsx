import { Play, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { api } from "@/lib/api";
import type { Workflow, WorkflowExecution } from "@/types/api";
import { isActiveRun, RunTimeline, WorkflowSequence } from "./WorkflowSequence";
import { parseVariables, workflowError } from "./workflowDefinition";

type RunDetail = Awaited<ReturnType<typeof api.getWorkflowExecution>>;

function StartRun({
  workflow,
  onStarted,
}: {
  workflow: Workflow;
  onStarted: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [variables, setVariables] = useState("");
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);

  async function start() {
    if (starting) return;
    setStarting(true);
    setError("");
    try {
      const { executionId } = await api.executeWorkflow(workflow.id, parseVariables(variables));
      setOpen(false);
      setVariables("");
      onStarted(executionId);
    } catch (error) {
      setError(
        workflowError(
          error,
          "Could not confirm the run. Refresh the run history before trying again."
        )
      );
    } finally {
      setStarting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (starting) return;
        setOpen(next);
        setError("");
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" className="min-h-11 gap-2">
          <Play className="h-4 w-4" aria-hidden="true" /> Run workflow
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[95dvh] grid-cols-1 overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">
            Run <bdi>{workflow.name}</bdi>?
          </DialogTitle>
          <DialogDescription>
            This starts the saved workflow on the daemon. Session steps can change files and incur
            API charges.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <label className="text-sm font-medium" htmlFor="run-variables">
            Run variables (optional JSON object)
          </label>
          <textarea
            id="run-variables"
            className="block min-h-28 w-full rounded-md border border-input bg-background p-3 font-mono text-base focus-visible:ring-2 focus-visible:ring-ring"
            placeholder="{}"
            spellCheck={false}
            autoCapitalize="off"
            disabled={starting}
            aria-describedby="run-variables-hint"
            value={variables}
            onChange={(event) => {
              setVariables(event.target.value);
              setError("");
            }}
          />
          <p id="run-variables-hint" className="text-sm text-muted-foreground">
            Variables are saved with this run. Keep secrets out of this field.
          </p>
        </div>
        {error && (
          <p role="alert" className="text-sm">
            {error}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => setOpen(false)}
            disabled={starting}
          >
            Cancel
          </Button>
          <Button type="button" className="min-h-11" onClick={start} disabled={starting}>
            {starting ? "Starting…" : "Start run"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SelectedRun({
  workflow,
  runId,
  onStatus,
  onRefresh,
}: {
  workflow: Workflow;
  runId: string;
  onStatus: (run: WorkflowExecution) => void;
  onRefresh: (id: string) => void;
}) {
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const { id: workflowId, definition } = workflow;

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function readRun() {
      try {
        const data = await api.getWorkflowExecution(workflowId, runId);
        if (!active) return;
        setDetail(data);
        onStatus(data.execution);
        if (isActiveRun(data.execution.status)) timer = setTimeout(readRun, 2500);
      } catch {
        if (active) setFailed(true);
      }
    }
    readRun();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [workflowId, runId, onStatus]);

  async function cancel() {
    if (cancelling || !window.confirm(`Cancel run ${runId}? This can stop its active sessions.`))
      return;
    setCancelling(true);
    try {
      const result = await api.cancelExecution(workflowId, runId);
      if ("cancelMode" in result && result.cancelMode === "fallback") {
        toast.warning("The run was marked cancelled. Check its sessions separately.");
      }
      onRefresh(runId);
    } catch {
      toast.error("Could not confirm cancellation. Refresh the run to check its status.");
    } finally {
      setCancelling(false);
    }
  }

  if (failed) {
    return (
      <p role="alert" className="text-sm">
        Could not update this run. Refresh to try again.
      </p>
    );
  }
  if (!detail)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading steps…
      </p>
    );
  const own = detail.execution.definition;
  return (
    <>
      <RunTimeline {...detail} />
      {own && JSON.stringify(own) !== JSON.stringify(definition) && (
        <WorkflowSequence definition={own} title="Steps when this run started" />
      )}
      {isActiveRun(detail.execution.status) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">Updating automatically</p>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={cancelling}
            onClick={cancel}
          >
            {cancelling ? "Cancelling…" : "Cancel run"}
          </Button>
        </div>
      )}
    </>
  );
}

export function WorkflowRuns({ workflow }: { workflow: Workflow }) {
  const [request, setRequest] = useState<{ preferredId?: string }>({});
  const [runs, setRuns] = useState<WorkflowExecution[] | null>(null);
  const [selected, setSelected] = useState<string>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    api.getWorkflowExecutions(workflow.id).then(
      ({ executions }) => {
        if (!active) return;
        setRuns(executions);
        setSelected(request.preferredId ?? executions[0]?.id);
      },
      () => {
        if (active) setFailed(true);
      }
    );
    return () => {
      active = false;
    };
  }, [workflow.id, request]);

  function refresh(preferredId?: string) {
    setRuns(null);
    setFailed(false);
    setRequest({ preferredId });
  }

  const updateStatus = useCallback((run: WorkflowExecution) => {
    setRuns((items) => items?.map((item) => (item.id === run.id ? run : item)) ?? null);
  }, []);

  return (
    <section aria-label="Run history" className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Run history</h3>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            className="min-h-11 gap-2"
            variant="outline"
            onClick={() => refresh(selected)}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" /> Refresh
          </Button>
          <StartRun workflow={workflow} onStarted={refresh} />
        </div>
      </div>

      {failed ? (
        <p role="alert" className="text-sm">
          Could not load runs. Refresh to try again.
        </p>
      ) : !runs ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading run history…
        </p>
      ) : selected ? (
        <>
          <label className="block space-y-1.5">
            <span className="text-sm font-medium">Selected run</span>
            <select
              className="block min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-base sm:text-sm"
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
            >
              {runs.map((run) => (
                <option key={run.id} value={run.id}>
                  {new Date(run.startedAt).toLocaleString()} · {run.status} · {run.id.slice(0, 8)}
                </option>
              ))}
            </select>
          </label>
          <SelectedRun
            key={selected}
            workflow={workflow}
            runId={selected}
            onStatus={updateStatus}
            onRefresh={refresh}
          />
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          No runs yet. Each run will show the steps in the order they started.
        </p>
      )}
    </section>
  );
}
