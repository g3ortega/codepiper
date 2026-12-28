import type { ParallelLaunch } from "@codepiper/core/src/parallel";
import { Plus } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useSessionNavigation } from "@/components/layout/SessionNavigation";
import { letter } from "@/components/parallel/changeSet";
import { LaunchForm, selectStyle, warningStyle } from "@/components/parallel/LaunchForm";
import { RunReview } from "@/components/parallel/RunReview";
import { useComparisonRequest } from "@/components/parallel/useComparisonRequest";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

async function loadGroups(signal: AbortSignal) {
  return (await api.parallelGroups(signal)).groups;
}

export default function ParallelPage() {
  const [search, setSearch] = useSearchParams();
  const { refresh: refreshSessions } = useSessionNavigation();
  const { data: groups, error, refresh } = useComparisonRequest(loadGroups);
  const [launch, setLaunch] = useState<ParallelLaunch>();
  const selected = search.get("run") ?? groups?.[0]?.id ?? "new";
  const active = launch?.group.id === selected ? launch : undefined;
  function choose(run: string) {
    setSearch({ run });
  }
  function launched(data: ParallelLaunch) {
    setLaunch(data);
    void refreshSessions();
    refresh();
    choose(data.group.id);
  }
  return (
    <div className="mx-auto max-w-7xl space-y-6 p-4 md:p-8">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight md:text-3xl">Parallel sessions</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Start from one commit and compare independent approaches.
          </p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:w-full">
          {!!groups?.length && (
            <select
              aria-label="Run history"
              value={selected}
              className={cn(selectStyle, "max-w-full flex-1 sm:max-w-72")}
              onChange={(event) => choose(event.target.value)}
            >
              <option value="new">New run</option>
              {groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.label} · {group.id.slice(0, 8)}
                </option>
              ))}
            </select>
          )}
          {selected !== "new" && (
            <Button className="shrink-0 gap-2" onClick={() => choose("new")}>
              <Plus size={16} aria-hidden />
              New run
            </Button>
          )}
        </div>
      </header>
      {error && (
        <div role="alert" className={warningStyle}>
          {error}{" "}
          <button type="button" className="underline" onClick={refresh}>
            Retry
          </button>
        </div>
      )}
      {active?.dirtySource && (
        <p className={warningStyle} role="status">
          Existing local edits stayed in the source checkout.
        </p>
      )}
      {active?.failures.map((entry) => (
        <p role="alert" className={warningStyle} key={entry.index}>
          Terminal {letter(entry.index)} did not start. Inspect{" "}
          <code className="break-all">{entry.cwd}</code> with <code>git worktree list</code>.
        </p>
      ))}
      {!(groups || error || search.has("run")) ? (
        <p role="status">Loading runs…</p>
      ) : selected === "new" ? (
        <LaunchForm onLaunch={launched} />
      ) : /^[a-f0-9-]{36}$/.test(selected) ? (
        <RunReview key={selected} id={selected} />
      ) : (
        <p role="alert" className={warningStyle}>
          Choose a run from your history.
        </p>
      )}
    </div>
  );
}
