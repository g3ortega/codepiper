import type { RetainedWorktree } from "@codepiper/core/src/retainedWorktrees";
import { Check, Copy, FolderSearch, GitBranch, X } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { FolderPicker } from "@/components/FolderPicker";
import { directoryIssue } from "@/components/sessions/sessionLaunch";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { useLaunchCheck } from "@/lib/hooks/useLaunchCheck";

const labels = {
  verified: "Verified",
  unknown: "Check incomplete",
  missing: "Directory missing",
  unverified: "Couldn’t verify",
};

function Checkout({ item }: { item: RetainedWorktree }) {
  const [copy, setCopy] = useState<"copied" | "failed" | "pending">();
  const { branch, head, cwd, state, counts } = item;
  const verified = state === "verified";
  async function copyPath() {
    setCopy("pending");
    try {
      await navigator.clipboard.writeText(cwd);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  }
  return (
    <li className="space-y-2 border-t px-4 py-4 text-sm sm:px-6">
      <div className="flex flex-wrap items-center gap-2">
        {verified && (
          <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold">
            <GitBranch className="size-4 shrink-0" aria-hidden />
            <bdi className="break-all">{branch === "HEAD" ? "Detached HEAD" : branch}</bdi>
          </span>
        )}
        <span
          className={
            verified
              ? "text-xs text-emerald-700 dark:text-emerald-300"
              : "font-medium text-amber-800 dark:text-amber-300"
          }
        >
          {labels[state]}
        </span>
        {verified && head && (
          <code className="text-xs text-muted-foreground sm:ml-auto">{head.slice(0, 10)}</code>
        )}
      </div>
      <code className="block select-all whitespace-pre-wrap break-all text-xs text-muted-foreground">
        {cwd}
      </code>
      {verified ? (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          {counts ? (
            <p className="flex flex-wrap gap-x-3 tabular-nums text-xs">
              <span>
                {counts.tracked} tracked {counts.tracked === 1 ? "change" : "changes"}
              </span>
              <span>{counts.untracked} untracked</span>
              <span>{counts.ignored} ignored</span>
            </p>
          ) : (
            <p className="text-xs">Change counts unavailable</p>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={copy === "pending"}
            onClick={copyPath}
            className="min-h-11 gap-2 text-xs"
          >
            {copy === "copied" ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
            {copy === "copied" ? "Copied" : "Copy path"}
          </Button>
          {copy === "failed" && (
            <p role="status" className="w-full text-xs">
              Select the path above to copy it manually.
            </p>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          Only Git’s registration is shown. Check the path locally before using it.
        </p>
      )}
    </li>
  );
}

function Inspector({ initial, paths }: { initial?: string; paths: string[] }) {
  const inputId = useId();
  const [cwd, setCwd] = useState(initial ?? "");
  const [submitted, setSubmitted] = useState("");
  function changeSource(path: string) {
    if (path === cwd) return;
    setCwd(path);
    setSubmitted("");
  }
  const issue = directoryIssue(cwd);
  const read = useMemo(
    () =>
      submitted && submitted === cwd
        ? (signal: AbortSignal) => api.inspectRetainedWorktrees(submitted, signal)
        : null,
    [submitted, cwd]
  );
  const { data, pending, failed, retry } = useLaunchCheck(read);
  const count = data?.worktrees.length ?? 0;
  return (
    <DialogContent className="max-h-[calc(100dvh-24px)] !w-[calc(100%-24px)] max-w-2xl grid-cols-1 grid-rows-[auto_minmax(0,1fr)] !gap-0 overflow-hidden rounded-xl !p-0">
      <DialogHeader className="flex-row items-start justify-between gap-3 border-b p-4 text-left sm:px-6">
        <div className="space-y-1">
          <DialogTitle>Find checkouts</DialogTitle>
          <DialogDescription>
            Inspect Git worktrees after a run leaves history. This check never removes work or
            starts a terminal.
          </DialogDescription>
        </div>
        <DialogClose asChild>
          <Button
            variant="ghost"
            className="size-11 shrink-0 !p-0"
            aria-label="Close checkout inspector"
          >
            <X size={18} aria-hidden />
          </Button>
        </DialogClose>
      </DialogHeader>
      <div className="min-h-0 overflow-auto overscroll-contain">
        <form
          className="space-y-2 p-4 sm:px-6"
          onSubmit={(event) => {
            event.preventDefault();
            if (!cwd || issue || pending) return;
            if (submitted === cwd) retry();
            else setSubmitted(cwd);
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-1">
            <label htmlFor={inputId} className="text-sm font-semibold">
              Source repository
            </label>
            <FolderPicker value={cwd} recent={paths} onSelect={changeSource} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Input
              id={inputId}
              list={`${inputId}-sources`}
              className="h-11 min-w-0 flex-1 basis-64 font-mono text-base sm:text-sm"
              placeholder="/path/to/project"
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              value={cwd}
              onChange={(event) => changeSource(event.target.value)}
            />
            <datalist id={`${inputId}-sources`}>
              {paths.map((path) => (
                <option value={path} key={path} />
              ))}
            </datalist>
            <Button
              type="submit"
              disabled={!cwd || !!issue || pending}
              className="min-h-11 max-sm:w-full"
            >
              {pending ? "Checking…" : submitted ? "Check again" : "Inspect worktrees"}
            </Button>
          </div>
          {issue && (
            <p role="alert" className="text-sm text-destructive">
              {issue}
            </p>
          )}
          {failed && (
            <p role="alert" className="text-sm text-destructive">
              Couldn’t read the worktree list. Check the source path, Git access and daemon version.
            </p>
          )}
        </form>
        {data && (
          <>
            <div className="space-y-1 border-t bg-muted/40 px-4 py-3 text-xs sm:px-6">
              <p role="status" className="font-semibold text-sm">
                {count
                  ? `${count} matching ${count === 1 ? "path" : "paths"}`
                  : "No matching worktrees found"}
              </p>
              <code className="block break-all">{data.repoRoot}</code>
              {data.truncated && (
                <p className="text-amber-800 dark:text-amber-300">
                  Partial results. The check stops after 32 paths or 7 seconds. Run{" "}
                  <code>git worktree list</code> locally for the full list.
                </p>
              )}
              <p className="text-muted-foreground">
                Includes active and older paths in CodePiper’s layout. A verified path belongs to
                this repository. It can still be in use. Git may count a whole directory as one
                entry.
              </p>
            </div>
            {count > 0 && (
              <ul aria-label="Matching worktrees">
                {data.worktrees.map((item) => (
                  <Checkout item={item} key={item.cwd} />
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </DialogContent>
  );
}

export function RetainedCheckouts({
  initial,
  paths,
  disabled,
}: {
  initial?: string;
  paths: string[];
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" disabled={disabled} className="min-h-11 gap-2">
          <FolderSearch size={16} aria-hidden /> Find checkouts
        </Button>
      </DialogTrigger>
      {open && <Inspector initial={initial} paths={paths} />}
    </Dialog>
  );
}
