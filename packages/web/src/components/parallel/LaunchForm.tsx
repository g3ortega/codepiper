import type { KnownProviderId } from "@codepiper/core";
import type { LaunchModel } from "@codepiper/core/src/launchModel";
import type { ParallelGroup, ParallelLaunch } from "@codepiper/core/src/parallel";
import { sessionProjectPath } from "@codepiper/core/src/sessionLibrary";
import { CheckCircle2, GitBranch, GitFork, Minus, Plus, Terminal } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { FolderPicker, recentFolders } from "@/components/FolderPicker";
import {
  useInitialLibraryVisit,
  useSessionNavigation,
} from "@/components/layout/SessionNavigation";
import { ProviderLogo } from "@/components/sessions/ProviderLogo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, LaunchOutcomeUnknown } from "@/lib/api";
import { useLaunchCheck } from "@/lib/hooks/useLaunchCheck";
import { useProviderCatalog } from "@/lib/hooks/useProviderCatalog";
import { getProviderInfo } from "@/lib/providerCapabilities";
import { newReference } from "@/lib/sessionAttempt";
import { cn } from "@/lib/utils";
import { ModelPicker, useModelPicker } from "../sessions/ModelPicker";
import { modelChoices, parallelModels } from "../sessions/modelChoice";
import { LaunchRecovery, type RecoveryProps } from "./LaunchRecovery";
import { runProviders } from "./runProviders";

const loadWorkspaces = (signal: AbortSignal) => api.getWorkspaces(signal);
const positions = ["A", "B", "C", "D"];
export const selectStyle =
  "h-11 w-full min-w-0 truncate rounded-md border border-input bg-background px-2.5 text-sm focus-visible:outline-2 focus-visible:outline-ring";
export const warningStyle =
  "rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-sm text-amber-800 dark:text-amber-300 break-words";

interface LaunchProps extends RecoveryProps {
  onLaunch: (result: ParallelLaunch) => void;
  onTrack: (id?: string) => void;
  from?: ParallelGroup;
  onBusy: (value: boolean) => void;
}

export function LaunchForm({
  onLaunch,
  launchId,
  onTrack,
  from,
  onChoose,
  onCheckHistory,
  groups,
  checkingHistory,
  historyError,
  onBusy,
}: LaunchProps) {
  const { sessions } = useSessionNavigation();
  const source = useInitialLibraryVisit("parallel")?.query;
  const [cwd, setCwd] = useState(from?.repoRoot ?? source?.project ?? "");
  const [label, setLabel] = useState(from?.label ?? "");
  const [base, setBase] = useState(from?.baseCommit ?? "");
  const [selection, setSelection] = useState<KnownProviderId[] | undefined>(from?.providers);
  const [choices, setChoices] = useState<(LaunchModel | null)[]>(from?.models ?? []);
  const picker = useModelPicker(sessions);
  const [error, setError] = useState("");
  const [lost, setLost] = useState(false);
  const [pending, setPending] = useState(false);
  const unknown = !pending && (lost || !!launchId);
  const request = useRef<AbortController | null>(null);
  const catalog = useProviderCatalog();
  const roster = runProviders(catalog.providers, source?.provider);
  const providers = selection ?? roster.pair;
  const tools = providers.map((id) => catalog.providers.find((item) => item.id === id));
  const modelIssues = tools.map(
    (tool, i) => tool && modelChoices(tool, choices[i] ?? {}, picker.models).error
  );
  function chooseModel(i: number, choice: LaunchModel | null) {
    setSelection(providers);
    setChoices(providers.map((_, j) => (i === j ? choice : (choices[j] ?? null))));
    setError("");
  }
  const blockers = [
    ...new Set(
      roster.choices
        .filter((option) => providers.includes(option.id))
        .map((option) => option.blocked)
        .filter(Boolean)
    ),
  ];
  const { data: saved } = useLaunchCheck(loadWorkspaces);
  const recent = useMemo(() => recentFolders(sessions, sessionProjectPath), [sessions]);
  const paths = new Set([
    ...(saved?.workspaces ?? []).map((item) => item.path),
    ...recent,
    ...(groups ?? []).map((group) => group.repoRoot),
  ]);
  function changeDirectory(path: string) {
    if (path === cwd) return;
    if (cwd) setBase("");
    setCwd(path);
    if (!unknown) setError("");
  }
  const check = useMemo(
    () =>
      cwd.startsWith("/") ? (signal: AbortSignal) => api.validateSession({ cwd }, signal) : null,
    [cwd]
  );
  const {
    data: preview,
    failed: checkError,
    pending: checkingDirectory,
    retry: recheck,
  } = useLaunchCheck(check, 300);
  const info = preview?.gitInfo;
  const invalid = preview && !(preview.valid && preview.isGitRepo);
  const canSubmit =
    !!check &&
    !pending &&
    !unknown &&
    !checkingDirectory &&
    !invalid &&
    !catalog.pending &&
    !catalog.failed &&
    !blockers.length &&
    !modelIssues.some(Boolean);

  useEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
      onBusy(false);
    },
    [onBusy]
  );

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError("");
    setPending(true);
    onBusy(true);
    const timer = setTimeout(() => controller.abort(), 90_000);
    try {
      const id = newReference();
      onTrack(id);
      const result = await api.launchParallel(
        {
          cwd,
          providers,
          ...parallelModels(choices, providers.length),
          label: label.trim() || undefined,
          base: base.trim() || undefined,
        },
        controller.signal,
        id
      );
      if (request.current === controller) onLaunch(result);
    } catch (err) {
      if (request.current !== controller) return;
      setError(err instanceof Error ? err.message : "Could not launch sessions.");
      setLost(err instanceof LaunchOutcomeUnknown);
      if (!(err instanceof LaunchOutcomeUnknown)) onTrack();
    } finally {
      clearTimeout(timer);
      if (request.current === controller) {
        request.current = null;
        setPending(false);
        onBusy(false);
      }
    }
  }

  return (
    <form onSubmit={submit} className="overflow-hidden rounded-xl border bg-card shadow-sm">
      {unknown && (
        <LaunchRecovery
          launchId={launchId}
          error={error}
          groups={groups}
          checkingHistory={checkingHistory}
          historyError={historyError}
          onChoose={onChoose}
          onCheckHistory={onCheckHistory}
          onReset={() => {
            setLost(false);
            setError("");
            onTrack();
          }}
        />
      )}
      {from && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-5 py-3 text-sm">
          <div className="min-w-0">
            <p className="break-words font-medium">
              Reusing settings from {from.label} · {from.id.slice(0, 8)}
            </p>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              The original commit is selected. Starting creates new checkouts for every terminal.
              Existing work stays in place.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={() => onChoose(from.id)}
            disabled={pending}
          >
            Back to run
          </Button>
        </div>
      )}
      <fieldset
        className="grid min-w-0 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.08fr)]"
        disabled={pending}
      >
        <div className="min-w-0 space-y-5 p-5 sm:p-7">
          <h2 className="flex items-center gap-2 font-semibold">
            <GitBranch size={17} aria-hidden />
            Starting point
          </h2>
          <div className="space-y-2 text-sm font-medium">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <label htmlFor="parallel-repo">Repository directory</label>
              <FolderPicker value={cwd} recent={recent} onSelect={changeDirectory} />
            </div>
            <Input
              id="parallel-repo"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="/path/to/project"
              className="min-h-[44px] font-mono text-base sm:text-sm"
              list="parallel-paths"
              value={cwd}
              required
              onChange={(event) => changeDirectory(event.target.value)}
            />
            <datalist id="parallel-paths">
              {[...paths].map((dir) => (
                <option key={dir} value={dir} />
              ))}
            </datalist>
          </div>
          {cwd && !check && (
            <p className={warningStyle} role="status">
              Use an absolute path on the daemon host.
            </p>
          )}
          {checkingDirectory && (
            <p role="status" className="text-xs text-muted-foreground">
              Checking repository…
            </p>
          )}
          {info && (
            <div className="flex items-start gap-2 text-xs text-muted-foreground">
              <CheckCircle2
                className="shrink-0 text-emerald-600 dark:text-emerald-400"
                size={14}
                aria-hidden
              />
              <span className="break-all">
                {info.repoRoot} · {info.currentBranch}
              </span>
            </div>
          )}
          {invalid && (
            <p role="alert" className={warningStyle}>
              {preview.errors?.[0] ?? "Choose a Git repository."}{" "}
              <button type="button" className="underline" onClick={recheck}>
                Check again
              </button>
            </p>
          )}
          {checkError && (
            <p role="status" className={warningStyle}>
              Couldn’t check this directory. The daemon will check it at launch.{" "}
              <button type="button" className="underline" onClick={recheck}>
                Retry check
              </button>
            </p>
          )}
          {info?.hasUncommittedChanges && (
            <p role="status" className={warningStyle}>
              Local edits will stay in your original checkout.
            </p>
          )}
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
            <label htmlFor="parallel-name" className="space-y-2 text-sm font-medium">
              <span>Run name</span>
              <Input
                id="parallel-name"
                value={label}
                maxLength={80}
                onChange={(event) => setLabel(event.target.value)}
                placeholder={info?.repoRoot.split("/").pop() || "Optional"}
              />
            </label>
            <label htmlFor="parallel-ref" className="space-y-2 text-sm font-medium">
              <span>Branch or commit</span>
              <Input
                id="parallel-ref"
                className="font-mono"
                list="parallel-refs"
                value={base}
                onChange={(event) => setBase(event.target.value)}
                placeholder="HEAD"
                maxLength={256}
              />
              <datalist id="parallel-refs">
                {info?.branches?.map((branch) => (
                  <option key={branch} value={branch} />
                ))}
              </datalist>
            </label>
          </div>
          <p className="text-sm leading-relaxed text-muted-foreground">
            Only committed files are copied. Each terminal gets its own Git branch and worktree.
            Stopping a terminal keeps that checkout on disk.
          </p>
        </div>
        <div className="min-w-0 bg-muted/25 p-5 sm:p-7 border-t lg:border-l lg:border-t-0">
          <div className="mb-5 flex items-center justify-between gap-3">
            <h2 className="flex items-center gap-2 font-semibold">
              <Terminal size={17} aria-hidden />
              Terminals
            </h2>
            <span className="font-mono text-xs text-muted-foreground">{providers.length} / 4</span>
          </div>
          <div className="ml-2 flex min-w-0 items-center gap-2 font-mono text-sm text-muted-foreground">
            <span className="rounded-full border-[3px] border-primary size-3 shrink-0" />
            <span className="truncate">{base.trim() || info?.currentBranch || "HEAD"}</span>
          </div>
          {catalog.pending ? (
            <p className="py-5 text-sm text-muted-foreground" role="status">
              Checking provider commands…
            </p>
          ) : (
            providers.map((provider, i) => {
              const letter = positions[i];
              const info = tools[i];
              return (
                <div key={letter} className="relative min-w-0 pl-8 pt-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      aria-hidden
                      className={cn(
                        "absolute left-[13px] top-0 w-4 rounded-bl-lg border-b border-l border-primary/60 h-[32px]",
                        i < providers.length - 1 &&
                          "after:absolute after:left-[-1px] after:top-5 after:h-8 after:border-l after:border-primary/60"
                      )}
                    />
                    <span className="font-mono text-xs text-muted-foreground">{letter}</span>
                    <ProviderLogo provider={provider} size={22} />
                    <select
                      className={selectStyle}
                      aria-label={`Provider ${letter}`}
                      value={provider}
                      onChange={(event) => {
                        chooseModel(i, null);
                        setSelection(
                          providers.map((value, j) =>
                            j === i ? (event.target.value as KnownProviderId) : value
                          )
                        );
                      }}
                    >
                      {roster.choices.map(({ id, blocked }) => (
                        <option key={id} value={id} disabled={!!blocked}>
                          {getProviderInfo(id).label}
                          {blocked && " · unavailable"}
                        </option>
                      ))}
                    </select>
                    {providers.length > 2 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="shrink-0"
                        aria-label={`Remove terminal ${letter}`}
                        onClick={() => {
                          setSelection(providers.filter((_, j) => j !== i));
                          setChoices(choices.filter((_, j) => j !== i));
                        }}
                      >
                        <Minus size={16} aria-hidden />
                      </Button>
                    )}
                  </div>
                  {info && (info.launchHints?.model || modelIssues[i]) && (
                    <div className="mt-1.5">
                      <ModelPicker
                        key={provider}
                        provider={info}
                        choice={choices[i] ?? {}}
                        slot={letter}
                        catalog={picker}
                        onChange={(choice) => chooseModel(i, choice)}
                        error={modelIssues[i]}
                      />
                    </div>
                  )}
                </div>
              );
            })
          )}
          {!catalog.pending && roster.canLaunch && providers.length < 4 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mt-2 ml-5 gap-1"
              onClick={() => setSelection([...providers, roster.add(providers)])}
            >
              <Plus size={15} aria-hidden />
              Add terminal
            </Button>
          )}
          {!catalog.pending && (
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted-foreground">
              {catalog.failed ? (
                <p role="status" className={warningStyle}>
                  The provider check failed. Recheck tools before launching.
                </p>
              ) : blockers.length > 0 ? (
                <p role="status" className={warningStyle}>
                  {blockers.join(" ")} Run <code>codepiper doctor</code> on the daemon host.
                </p>
              ) : (
                <span>
                  {roster.choices.some(
                    (option) => providers.includes(option.id) && !option.verified
                  )
                    ? "Command availability is unknown."
                    : "Selected commands found on the daemon host."}
                </span>
              )}
              <button
                type="button"
                className="min-h-10 font-medium text-primary underline"
                onClick={() => {
                  if (!catalog.failed && roster.canLaunch) setSelection(providers);
                  catalog.retry();
                }}
              >
                Recheck tools
              </button>
            </div>
          )}
          <p className="mt-2 text-sm text-muted-foreground">
            You can choose the same provider more than once. Open each terminal to confirm trust and
            enter your task.
          </p>
        </div>
      </fieldset>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-4 sm:px-7">
        <p className="text-xs text-muted-foreground">No prompts are sent automatically.</p>
        <Button className="gap-2 max-sm:w-full" type="submit" disabled={!canSubmit}>
          <GitFork size={16} aria-hidden />
          {pending ? "Starting…" : `Start ${providers.length} terminals`}
        </Button>
        {error && !unknown && (
          <p role="alert" className={cn(warningStyle, "w-full")}>
            {error}
          </p>
        )}
      </div>
    </form>
  );
}
