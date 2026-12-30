import type { ParallelLaunch } from "@codepiper/core/src/parallel";
import { isLaunchId } from "@codepiper/core/src/sessionLaunch";
import { Plus } from "lucide-react";
import { useCallback, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useSessionNavigation } from "@/components/layout/SessionNavigation";
import { LaunchForm, selectStyle, warningStyle } from "@/components/parallel/LaunchForm";
import { RecoveredRun } from "@/components/parallel/LaunchRecovery";
import { RetainedCheckouts } from "@/components/parallel/RetainedCheckouts";
import { RunReview, type RunSnapshot } from "@/components/parallel/RunReview";
import { runProgress } from "@/components/parallel/runSlots";
import { useComparisonRequest } from "@/components/parallel/useComparisonRequest";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

export default function ParallelPage() {
  const [search, setSearch] = useSearchParams();
  const { refresh: refreshSessions, beginRead, statuses } = useSessionNavigation();
  const [snapshot, setSnapshot] = useState<RunSnapshot>();
  const [expired, setExpired] = useState<ReadonlySet<string>>(() => new Set());
  const loadGroups = useCallback(
    async (signal: AbortSignal) => {
      const revision = beginRead();
      return { revision, groups: (await api.parallelGroups(signal)).groups };
    },
    [beginRead]
  );
  const { data: history, error, refresh, loading } = useComparisonRequest(loadGroups);
  const groups = history?.groups.filter((group) => !expired.has(group.id));
  const [launch, setLaunch] = useState<ParallelLaunch>();
  const [busy, setBusy] = useState(false);
  const reuse = search.get("from");
  const reference = search.get("launch");
  const launchId = isLaunchId(reference) ? reference : undefined;
  const selected = search.get("run") ?? history?.groups[0]?.id ?? "new";
  const reviewable = /^[a-f0-9-]{36}$/.test(selected);
  const missing = selected !== "new" && (!reviewable || expired.has(selected));
  const removeExpired = useCallback((id: string) => {
    setExpired((current) => (current.has(id) ? current : new Set([...current, id])));
    setSnapshot((current) => (current?.group.id === id ? undefined : current));
    setLaunch((current) => (current?.group.id === id ? undefined : current));
  }, []);
  const showSnapshot = useCallback((next: RunSnapshot) => {
    setSnapshot(next);
    setExpired((current) => {
      if (!current.has(next.group.id)) return current;
      const remaining = new Set(current);
      remaining.delete(next.group.id);
      return remaining;
    });
  }, []);
  const recovered =
    launchId && selected === "new" && !busy && !loading && !error
      ? groups?.find((group) => group.launchId === launchId)
      : undefined;
  const active = launch?.group.id === selected ? launch : undefined;
  const from = groups?.find((group) => group.id === reuse);
  const repository =
    selected === "new"
      ? from?.repoRoot
      : snapshot?.group.id === selected
        ? snapshot.group.repoRoot
        : groups?.find((group) => group.id === selected)?.repoRoot;
  function trackLaunch(id?: string) {
    setSearch(
      { run: "new", ...(reuse ? { from: reuse } : {}), ...(id ? { launch: id } : {}) },
      { replace: true }
    );
  }
  function checkHistory() {
    if (!search.has("run")) trackLaunch(launchId);
    refresh();
    void refreshSessions();
  }
  function choose(run: string) {
    setSearch({ run }, { replace: !!recovered });
  }
  function launched(data: ParallelLaunch) {
    setLaunch(data);
    void refreshSessions();
    refresh();
    setSearch({ run: data.group.id }, { replace: true });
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
              value={missing ? "" : (recovered?.id ?? selected)}
              disabled={busy}
              className={cn(selectStyle, "max-w-full flex-1 sm:max-w-72")}
              onChange={(event) => choose(event.target.value)}
            >
              {missing && (
                <option disabled value="">
                  Choose another run
                </option>
              )}
              <option value="new">New run</option>
              {!missing && selected !== "new" && !groups.some((group) => group.id === selected) && (
                <option value={selected}>Current run · {selected.slice(0, 8)}</option>
              )}
              {groups.map((group) => {
                const detail = group.id === snapshot?.group.id ? snapshot : undefined;
                const progress = runProgress(
                  detail?.group ?? group,
                  statuses,
                  detail?.revision ?? history?.revision
                );
                return (
                  <option key={group.id} value={group.id}>
                    {group.label} · {group.id.slice(0, 8)} · {detail?.stale && "Last checked · "}
                    {progress.text}
                  </option>
                );
              })}
            </select>
          )}
          <RetainedCheckouts
            initial={repository}
            paths={[...new Set(groups?.map((group) => group.repoRoot))]}
            disabled={busy}
          />
          {(selected !== "new" || (reuse && !launchId)) && (
            <Button disabled={busy} className="shrink-0 gap-2" onClick={() => choose("new")}>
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
      {recovered ? (
        <RecoveredRun run={recovered} onChoose={choose} />
      ) : !(groups || error) && (!search.has("run") || launchId) ? (
        <p role="status">Loading runs…</p>
      ) : selected === "new" ? (
        reuse && !from && (!launchId || loading) ? (
          loading ? (
            <p role="status">Loading settings…</p>
          ) : (
            <p className={warningStyle} role="alert">
              The original settings aren’t in this run history. Choose a run or start with a blank
              form.
            </p>
          )
        ) : (
          <LaunchForm
            key={from?.id ?? "new"}
            from={from}
            onLaunch={launched}
            launchId={launchId}
            onTrack={trackLaunch}
            onBusy={setBusy}
            groups={groups}
            checkingHistory={loading}
            historyError={error}
            onChoose={choose}
            onCheckHistory={checkHistory}
          />
        )
      ) : reviewable ? (
        <RunReview
          key={selected}
          id={selected}
          launch={active}
          onSnapshot={showSnapshot}
          onMissing={removeExpired}
          onReuse={() => {
            refresh();
            setSearch({ run: "new", from: selected });
          }}
        />
      ) : (
        <p role="alert" className={warningStyle}>
          Choose a run from your history.
        </p>
      )}
    </div>
  );
}
