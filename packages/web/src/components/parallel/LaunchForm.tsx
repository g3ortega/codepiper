import type { KnownProviderId } from "@codepiper/core";
import type { ParallelLaunch } from "@codepiper/core/src/parallel";
import { CheckCircle2, GitBranch, GitFork, Minus, Plus, Terminal } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { useSessionNavigation } from "@/components/layout/SessionNavigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { getProviderPresentation } from "@/lib/providerPresentation";
import { cn } from "@/lib/utils";
import type { ValidateSessionResult } from "@/types/api";

const choices: KnownProviderId[] = ["codex", "opencode", "claude-code"];
const positions = ["A", "B", "C", "D"];
export const selectStyle =
  "h-10 w-full min-w-0 truncate rounded-md border border-input bg-background px-2.5 text-sm focus-visible:outline-2 focus-visible:outline-ring";
export const warningStyle =
  "rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-sm text-amber-800 dark:text-amber-300 break-words";

export function LaunchForm({ onLaunch }: { onLaunch: (result: ParallelLaunch) => void }) {
  const { sessions } = useSessionNavigation();
  const [cwd, setCwd] = useState("");
  const [label, setLabel] = useState("");
  const [base, setBase] = useState("");
  const [providers, setProviders] = useState<KnownProviderId[]>(["codex", "opencode"]);
  const [result, setResult] = useState<{ cwd: string; value: ValidateSessionResult }>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [checkError, setCheckError] = useState("");
  const [saved, setSaved] = useState<string[]>([]);
  const paths = new Set([...saved, ...sessions.map((session) => session.cwd)]);
  const preview = result?.cwd === cwd ? result.value : undefined;
  const info = preview?.gitInfo;

  useEffect(() => {
    void api
      .getWorkspaces()
      .then(({ workspaces }) => setSaved(workspaces.map(({ path }) => path)))
      .catch(() => setSaved([]));
  }, []);

  useEffect(() => {
    if (!cwd.startsWith("/")) return;
    let active = true;
    const timer = setTimeout(() => {
      api
        .validateSession({ cwd })
        .then((value) => {
          if (active) setResult({ cwd, value });
        })
        .catch(() => {
          if (active)
            setCheckError("Could not check this directory. You can still try to start a run.");
        });
    }, 300);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [cwd]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setError("");
    setPending(true);
    try {
      onLaunch(
        await api.launchParallel({
          cwd,
          providers,
          label: label.trim() || undefined,
          base: base.trim() || undefined,
        })
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not launch sessions.");
    } finally {
      setPending(false);
    }
  }

  const invalid = preview && !(preview.valid && preview.isGitRepo);
  return (
    <form onSubmit={submit} className="overflow-hidden rounded-xl border bg-card shadow-sm">
      <fieldset
        className="grid min-w-0 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.08fr)]"
        disabled={pending}
      >
        <div className="min-w-0 space-y-5 p-5 sm:p-7">
          <h2 className="flex items-center gap-2 font-semibold">
            <GitBranch size={17} aria-hidden />
            Starting point
          </h2>
          <label htmlFor="parallel-repo" className="block space-y-2 text-sm font-medium">
            <span>Repository directory</span>
            <Input
              id="parallel-repo"
              autoComplete="off"
              placeholder="/path/to/project"
              className="font-mono"
              list="parallel-paths"
              value={cwd}
              required
              onChange={(event) => {
                setCwd(event.target.value);
                setError("");
                setCheckError("");
              }}
            />
            <datalist id="parallel-paths">
              {[...paths].map((dir) => (
                <option key={dir} value={dir} />
              ))}
            </datalist>
          </label>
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
              {preview.errors[0] ?? "Choose a Git repository."}
            </p>
          )}
          {checkError && (
            <p role="status" className={warningStyle}>
              {checkError}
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
                {info?.branches.map((branch) => (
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
          {providers.map((provider, i) => {
            const { icon: Icon, className } = getProviderPresentation(provider);
            const letter = positions[i];
            return (
              <div key={letter} className="relative flex items-center gap-2 pl-8 pt-3">
                <span
                  aria-hidden
                  className={cn(
                    "absolute left-[13px] top-0 w-4 rounded-bl-lg border-b border-l border-primary/60 h-[32px]",
                    i < providers.length - 1 &&
                      "after:absolute after:left-[-1px] after:top-5 after:h-8 after:border-l after:border-primary/60"
                  )}
                />
                <span className="font-mono text-xs text-muted-foreground">{letter}</span>
                <span
                  className={cn(
                    "flex size-9 shrink-0 items-center justify-center rounded-lg border",
                    className
                  )}
                >
                  <Icon size={16} aria-hidden />
                </span>
                <select
                  className={selectStyle}
                  aria-label={`Provider ${letter}`}
                  value={provider}
                  onChange={(event) =>
                    setProviders(
                      providers.map((value, j) =>
                        j === i ? (event.target.value as KnownProviderId) : value
                      )
                    )
                  }
                >
                  {choices.map((id) => (
                    <option key={id} value={id}>
                      {getProviderPresentation(id).label}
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
                    onClick={() => setProviders(providers.filter((_, j) => j !== i))}
                  >
                    <Minus size={16} aria-hidden />
                  </Button>
                )}
              </div>
            );
          })}
          {providers.length < 4 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mt-2 ml-5 gap-1"
              onClick={() =>
                setProviders([
                  ...providers,
                  choices.find((id) => !providers.includes(id)) ?? "codex",
                ])
              }
            >
              <Plus size={15} aria-hidden />
              Add terminal
            </Button>
          )}
          <p className="mt-4 text-sm text-muted-foreground">
            You can choose the same provider more than once. Open each terminal to confirm trust and
            enter your task.
          </p>
        </div>
      </fieldset>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-4 sm:px-7">
        <p className="text-xs text-muted-foreground">No prompts are sent automatically.</p>
        <Button
          className="gap-2 max-sm:w-full"
          type="submit"
          disabled={pending || !cwd.startsWith("/") || !!invalid}
        >
          <GitFork size={16} aria-hidden />
          {pending ? "Starting…" : `Start ${providers.length} terminals`}
        </Button>
        {error && (
          <p role="alert" className={cn(warningStyle, "w-full")}>
            {error}
          </p>
        )}
      </div>
    </form>
  );
}
