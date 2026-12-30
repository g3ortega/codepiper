import { GitBranch } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { WorkflowEditor } from "@/components/workflows/WorkflowEditor";
import { WorkflowRuns } from "@/components/workflows/WorkflowRuns";
import { WorkflowSequence } from "@/components/workflows/WorkflowSequence";
import { isWorkflowId } from "@/components/workflows/workflowDefinition";
import { api } from "@/lib/api";
import { cn, formatRelativeTime } from "@/lib/utils";
import type { Workflow } from "@/types/api";

export default function WorkflowsPage() {
  const [workflows, setWorkflows] = useState<Workflow[] | "loading" | "failed">("loading");
  const [selectedId, setSelectedId] = useState<string>();
  const selected = Array.isArray(workflows)
    ? (workflows.find((workflow) => workflow.id === selectedId) ?? workflows[0])
    : undefined;

  useEffect(() => {
    if (workflows !== "loading") return;
    let active = true;
    api.getWorkflows().then(
      (response) => {
        if (active) setWorkflows(response.workflows);
      },
      () => {
        if (active) setWorkflows("failed");
      }
    );
    return () => {
      active = false;
    };
  }, [workflows]);

  function onChanged(workflow: Workflow) {
    setWorkflows((current) => {
      const list = Array.isArray(current) ? current : [];
      return list.some(({ id }) => id === workflow.id)
        ? list.map((item) => (item.id === workflow.id ? workflow : item))
        : [workflow, ...list];
    });
  }

  function onSaved(workflow: Workflow) {
    onChanged(workflow);
    setSelectedId(workflow.id);
    toast.success(`Saved workflow ${workflow.id}`);
  }

  const editor = { loaded: Array.isArray(workflows), onSaved, onChanged };

  return (
    <div className="mx-auto max-w-7xl p-4 md:p-8">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight md:text-3xl">Workflows</h1>
          <p className="mt-1 text-sm text-muted-foreground">Define steps and follow each run.</p>
        </div>
        <WorkflowEditor {...editor} />
      </div>

      {workflows === "loading" ? (
        <p role="status" className="py-12 text-center text-sm text-muted-foreground">
          Loading workflows…
        </p>
      ) : workflows === "failed" ? (
        <div className="rounded-xl border bg-card p-5">
          <p role="alert">Could not load workflows.</p>
          <Button
            type="button"
            variant="outline"
            className="mt-3 min-h-11"
            onClick={() => setWorkflows("loading")}
          >
            Try again
          </Button>
        </div>
      ) : !selected ? (
        <div className="flex min-h-56 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card/80 p-5 text-center">
          <GitBranch aria-hidden="true" className="h-8 w-8 text-muted-foreground" />
          <h2 className="font-semibold">No workflows yet</h2>
          <p className="text-sm text-muted-foreground">
            New workflows start with a sample log step.
          </p>
        </div>
      ) : (
        <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(14rem,1fr)_minmax(0,3fr)]">
          <label className="block min-w-0 space-y-1.5 lg:hidden">
            <span className="text-sm font-medium">Saved workflows</span>
            <select
              className="block min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-base"
              value={selected.id}
              onChange={(event) => setSelectedId(event.target.value)}
            >
              {workflows.map((workflow) => (
                <option key={workflow.id} value={workflow.id}>
                  {workflow.name} · {workflow.id}
                </option>
              ))}
            </select>
          </label>
          <section aria-label="Saved workflows" className="hidden min-w-0 space-y-2 lg:block">
            {workflows.map((workflow) => (
              <button
                type="button"
                key={workflow.id}
                aria-pressed={workflow.id === selected.id}
                onClick={() => setSelectedId(workflow.id)}
                className={cn(
                  "w-full rounded-lg border p-3 text-start [overflow-wrap:anywhere] hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
                  workflow.id === selected.id ? "border-primary bg-accent" : "border-border bg-card"
                )}
              >
                <span dir="auto" className="block text-sm font-medium">
                  {workflow.name}
                </span>
                <span className="mt-1 block font-mono text-xs text-muted-foreground">
                  {workflow.id}
                </span>
              </button>
            ))}
          </section>

          <article
            key={selected.id}
            className="min-w-0 space-y-5 rounded-xl border border-border bg-card/80 p-4 md:p-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">
                <h2 dir="auto" className="text-lg font-semibold">
                  {selected.name}
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  <code>{selected.id}</code> · Created {formatRelativeTime(selected.createdAt)}
                </p>
                {selected.description && (
                  <p dir="auto" className="mt-2 text-sm text-muted-foreground">
                    {selected.description}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {isWorkflowId(selected.id) && <WorkflowEditor original={selected} {...editor} />}
                <WorkflowEditor original={selected} copy {...editor} />
              </div>
            </div>

            <div className="grid gap-5 border-t pt-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <WorkflowSequence definition={selected.definition} />
              {isWorkflowId(selected.id) ? (
                <WorkflowRuns workflow={selected} />
              ) : (
                <p className="text-sm text-muted-foreground">
                  Edit as a copy with a supported ID to run this workflow.
                </p>
              )}
            </div>
          </article>
        </div>
      )}
    </div>
  );
}
