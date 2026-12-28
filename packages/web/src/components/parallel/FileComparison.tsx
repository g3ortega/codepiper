import type {
  ParallelChange,
  ParallelComparison,
  ParallelPatch,
  ParallelRetainedCandidate,
} from "@codepiper/core/src/parallel";
import { ArrowRight, ChevronRight, FileDiff, Search } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { getProviderPresentation } from "@/lib/providerPresentation";
import { cn } from "@/lib/utils";
import { changedFiles, comparisonCheckouts, type FileRow, initialSides, letter } from "./changeSet";
import { selectStyle, warningStyle } from "./LaunchForm";
import { useComparisonRequest } from "./useComparisonRequest";

function Count({ value }: { value?: ParallelChange | "untracked" | "renamed" }) {
  if (!value) return <span className="text-muted-foreground">—</span>;
  if (typeof value === "string")
    return <span className="text-muted-foreground">{value === "renamed" ? "Moved" : "New"}</span>;
  if (value.binary) return <>Binary</>;
  if (value.status === "R" && !value.additions && !value.deletions) return <>Moved</>;
  return (
    <span className="inline-flex max-w-full flex-wrap justify-center gap-x-1 break-all">
      <span className="text-emerald-700 dark:text-emerald-400">+{value.additions}</span>
      <span className="text-red-700 dark:text-rose-400">−{value.deletions}</span>
    </span>
  );
}

function Patch({ patch }: { patch: ParallelPatch }) {
  if (!patch.patch)
    return (
      <p className="p-4 text-sm text-muted-foreground">
        {patch.leftExists === patch.rightExists
          ? "Both sides contain the same text."
          : "An empty file was added or removed."}
      </p>
    );
  const lines = patch.patch.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  let offset = 0;
  return (
    <section aria-label="Unified diff">
      <pre
        className="max-h-[32rem] overflow-auto bg-background py-2 font-mono text-xs leading-6"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users need to scroll long patches.
        tabIndex={0}
      >
        {lines.map((line) => {
          offset += line.length + 1;
          const header =
            line.startsWith("@@") || line.startsWith("--- ") || line.startsWith("+++ ");
          return (
            <span
              key={offset}
              className={cn(
                "block min-w-max px-4",
                header
                  ? "text-muted-foreground"
                  : line.startsWith("+")
                    ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
                    : line.startsWith("-")
                      ? "bg-rose-500/10 text-rose-800 dark:text-rose-300"
                      : ""
              )}
            >
              {line}
              {"\n"}
            </span>
          );
        })}
      </pre>
    </section>
  );
}

function DiffPanel({ run, row }: { run: ParallelComparison; row: FileRow }) {
  const checkouts = comparisonCheckouts(run);
  const [selection, setSides] = useState(() => initialSides(checkouts, row));
  const readable = (member: ParallelRetainedCandidate) => {
    const change = row.changes.get(member.id);
    return (
      !member.error && change !== "untracked" && !(typeof change === "object" && change.binary)
    );
  };
  const available = new Set(checkouts.filter(readable).map((member) => member.id));
  const { left, right } =
    available.has(selection.right) && (selection.left === "base" || available.has(selection.left))
      ? selection
      : initialSides(checkouts, row);
  const load = useCallback(
    (signal: AbortSignal) => api.parallelPatch(run.id, { left, right, path: row.path }, signal),
    [run, left, right, row.path]
  );
  const { data: patch, error, loading } = useComparisonRequest(load);
  const option = (member: ParallelRetainedCandidate) => (
    <option key={member.id} value={member.id} disabled={!available.has(member.id)}>
      {letter(member.index)} · {getProviderPresentation(member.provider).label}
    </option>
  );
  return (
    <section className="min-w-0" aria-label="File comparison">
      <h3 className="flex items-start gap-2 p-4 pb-1 font-mono text-sm">
        <FileDiff className="mt-0.5 shrink-0" size={16} aria-hidden />
        <span className="whitespace-pre-wrap break-all">{row.path}</span>
      </h3>
      <div className="grid items-center grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-2 p-4">
        <select
          aria-label="Compare from"
          className={selectStyle}
          value={left}
          onChange={(event) => {
            const next = event.target.value;
            setSides({ left: next, right: next === right ? left : right });
          }}
        >
          <option value="base">Base · {run.baseCommit.slice(0, 8)}</option>
          {checkouts.filter((member) => left !== "base" || member.id !== right).map(option)}
        </select>
        <ArrowRight className="text-muted-foreground" size={16} aria-hidden />
        <select
          aria-label="Compare to"
          className={selectStyle}
          value={right}
          onChange={(event) => {
            const next = event.target.value;
            setSides({ left: next === left ? right : left, right: next });
          }}
        >
          {checkouts.map(option)}
        </select>
      </div>
      {error ? (
        <p role="alert" className={cn(warningStyle, "m-4 mt-0")}>
          {error}
        </p>
      ) : !loading && patch && patch.left === left && patch.right === right ? (
        <Patch patch={patch} />
      ) : (
        <p className="p-4 text-sm text-muted-foreground" role="status">
          Reading files…
        </p>
      )}
    </section>
  );
}

export function FileComparison({ run }: { run: ParallelComparison }) {
  const checkouts = useMemo(() => comparisonCheckouts(run), [run]);
  const rows = useMemo(() => changedFiles(checkouts), [checkouts]);
  const [query, setQuery] = useState("");
  const [shared, setShared] = useState(false);
  const [selected, setSelected] = useState("");
  const [limit, setLimit] = useState(50);
  const matches = rows.filter(
    (row) =>
      (!shared || row.changes.size > 1) && row.path.toLowerCase().includes(query.toLowerCase())
  );
  const visible = matches.slice(0, limit);
  const row = visible.find((row) => row.path === selected);
  if (!rows.length) {
    const readable = checkouts.some((item) => !item.error);
    const active = run.members.some(
      (item) => !item.error && item.status !== "STOPPED" && item.status !== "CRASHED"
    );
    return (
      <div className="rounded-xl border border-dashed p-8 text-center">
        <FileDiff size={22} className="mx-auto mb-2 text-muted-foreground" aria-hidden />
        <h3 className="font-semibold">
          {!readable ? "No readable checkouts" : "No file changes yet"}
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">
          {!readable
            ? "Check the terminal details above. Refresh after any checkout becomes available."
            : active
              ? "Open a terminal to start work, then refresh to compare edits."
              : "Available checkouts match the base. Refresh after making changes on disk."}
        </p>
      </div>
    );
  }
  return (
    <section aria-label="Changed paths" className="overflow-hidden rounded-xl border bg-card">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b p-4">
        <div className="flex items-center gap-3">
          <h3 className="font-semibold">Files</h3>
          <button
            type="button"
            onClick={() => {
              setShared(!shared);
              setLimit(50);
            }}
            aria-pressed={shared}
            className={cn(
              "rounded-md px-3 py-2 text-sm font-medium",
              shared
                ? "bg-primary text-primary-foreground"
                : "bg-muted text-muted-foreground hover:text-foreground"
            )}
          >
            {run.overlaps.length} shared
          </button>
        </div>
        <div className="relative max-sm:w-full">
          <Search className="absolute left-3 top-3 text-muted-foreground" size={16} aria-hidden />
          <Input
            aria-label="Filter changed files"
            type="search"
            placeholder="Filter paths"
            className="pl-9"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setLimit(50);
            }}
          />
        </div>
      </header>
      <div className="grid min-w-0 lg:grid-cols-[minmax(20rem,0.9fr)_minmax(0,1.25fr)]">
        <div className="max-h-80 min-w-0 overflow-auto border-b lg:max-h-[38rem] lg:border-b-0 lg:border-r">
          <div className="sticky top-0 z-10 flex gap-1 bg-muted px-2 py-2 text-xs text-muted-foreground sm:px-4">
            <span className="min-w-0 flex-1 break-words">
              {matches.length} {matches.length === 1 ? "path" : "paths"}
            </span>
            {checkouts.map((member) => (
              <span key={member.id} className="w-10 shrink-0 text-center sm:w-12">
                {letter(member.index)}
              </span>
            ))}
            <span className="size-3" />
          </div>
          {visible.map((file) => (
            <button
              type="button"
              key={file.path}
              className={cn(
                "flex w-full items-center gap-1 border-b px-2 py-3 text-left text-xs enabled:hover:bg-muted/60 sm:px-4",
                file.path === row?.path && "bg-cyan-500/10"
              )}
              disabled={!file.selectable}
              aria-pressed={file.path === row?.path}
              aria-label={file.selectable ? `Compare ${file.path}` : file.path}
              onClick={() => setSelected(file.path)}
            >
              <span className="min-w-0 flex-1 break-all whitespace-pre-wrap font-mono">
                {file.path}
              </span>
              {checkouts.map((member) => (
                <span
                  className="w-10 shrink-0 break-all text-center font-mono text-[11px] tabular-nums sm:w-12"
                  key={member.id}
                >
                  <Count value={file.changes.get(member.id)} />
                </span>
              ))}
              <ChevronRight
                size={12}
                aria-hidden
                className={cn("text-muted-foreground", !file.selectable && "invisible")}
              />
            </button>
          ))}
          {matches.length > visible.length && (
            <Button
              type="button"
              variant="ghost"
              className="w-full"
              onClick={() => setLimit(limit + 50)}
            >
              Show more files
            </Button>
          )}
          {!matches.length && (
            <p className="p-4 text-sm text-muted-foreground">No matching files.</p>
          )}
        </div>
        {row ? (
          <DiffPanel key={row.path} run={run} row={row} />
        ) : (
          <div className="flex flex-col justify-center gap-2 p-6 text-sm text-muted-foreground">
            <span className="font-semibold text-foreground">
              Select a tracked text file to compare
            </span>
            <p>
              Compare the file on disk with the starting commit or another terminal. Stage new files
              to include their text.
            </p>
            <p>Shared paths show where edits overlap. Git may still merge them cleanly.</p>
          </div>
        )}
      </div>
    </section>
  );
}
