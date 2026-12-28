import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  MessageSquare,
  Minus,
  Plus,
  Search,
} from "lucide-react";
import { useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { type Context, contextNames, type ReviewFile } from "./review";

interface FileTreeProps {
  files: ReviewFile[];
  selected?: string;
  reviewed?: Pick<ReadonlySet<string>, "has">;
  noteCounts: ReadonlyMap<string, number>;
  onSelect: (file: ReviewFile) => void;
  onStage: (paths: string[], stage: boolean) => void;
  busy: boolean;
}

function stagePaths(file: ReviewFile) {
  return file.status === "R" && file.origPath ? [file.origPath, file.path] : [file.path];
}

export function FileTree({
  files,
  selected,
  reviewed,
  noteCounts,
  onSelect,
  onStage,
  busy,
}: FileTreeProps) {
  const [query, setQuery] = useState("");
  const [closed, setClosed] = useState<Set<Context>>(new Set());
  const list = useRef<HTMLDivElement>(null);
  const matching = files.filter((f) =>
    [f.path, f.origPath].some((path) => path?.toLowerCase().includes(query.trim().toLowerCase()))
  );
  const groups = new Map<Context, ReviewFile[]>();
  for (const file of matching) {
    const group = groups.get(file.context);
    if (group) group.push(file);
    else groups.set(file.context, [file]);
  }
  const count = files.filter((f) => reviewed?.has(f.key)).length;
  const start = files.findIndex((f) => f.key === selected) + 1;
  const next = [...files.slice(start), ...files.slice(0, start)].find(
    (f) => !reviewed?.has(f.key) && f.key !== selected
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-2 border-b px-3 py-2">
        {reviewed && (
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium tabular-nums">
              {count} of {files.length} reviewed
            </span>
            <progress
              value={count}
              max={files.length}
              aria-label="Review progress"
              className="h-1.5 w-16 flex-1 appearance-none overflow-hidden rounded-full accent-primary [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary"
            />
            {next && (
              <button
                type="button"
                className="rounded px-1 py-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                onClick={() => {
                  setQuery("");
                  const expanded = new Set(closed);
                  expanded.delete(next.context);
                  setClosed(expanded);
                  onSelect(next);
                }}
              >
                Next to review
              </button>
            )}
          </div>
        )}
        <label className="flex items-center gap-2 rounded-md border bg-background px-2 focus-within:ring-2 focus-within:ring-ring">
          <Search className="size-4 text-muted-foreground" />
          <input
            type="search"
            aria-label="Filter changed files"
            placeholder="Filter changed files"
            className="min-h-10 min-w-0 flex-1 bg-transparent text-base outline-none md:min-h-8 md:text-sm"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setQuery("");
              if (event.key === "Enter" && matching[0]) onSelect(matching[0]);
            }}
          />
        </label>
      </div>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto py-1">
        {!matching.length && (
          <div className="p-4 text-center text-sm text-muted-foreground">
            No matching files.{" "}
            <button type="button" className="underline" onClick={() => setQuery("")}>
              Clear filter
            </button>
          </div>
        )}
        {Array.from(groups, ([context, entries]) => {
          const open = !closed.has(context) || !!query;
          const stage = context !== "staged";
          const action = stage ? "Stage" : "Unstage";
          const editable = context !== "commit" && context !== "branch";
          return (
            <div key={context}>
              <div className="flex items-center px-2 py-1 text-xs text-muted-foreground">
                <button
                  type="button"
                  aria-expanded={open}
                  disabled={!!query}
                  className="flex min-h-10 flex-1 items-center gap-1.5 rounded px-1 font-semibold hover:text-foreground md:min-h-8"
                  onClick={() => {
                    const changed = new Set(closed);
                    if (open) changed.add(context);
                    else changed.delete(context);
                    setClosed(changed);
                  }}
                >
                  {open ? (
                    <ChevronDown className="size-3.5" />
                  ) : (
                    <ChevronRight className="size-3.5" />
                  )}
                  {editable ? contextNames[context] : "Changed files"} ({entries.length})
                </button>
                {editable && open && entries.length > 1 && !query && (
                  <button
                    type="button"
                    disabled={busy}
                    className="min-h-10 rounded border px-2 hover:bg-accent hover:text-foreground disabled:opacity-50 md:min-h-7"
                    onClick={() => onStage(entries.flatMap(stagePaths), stage)}
                  >
                    {action} all
                  </button>
                )}
              </div>
              {open &&
                entries.map((file) => {
                  const active = selected === file.key;
                  const done = reviewed?.has(file.key);
                  const notes = noteCounts.get(file.key);
                  const label = `${contextNames[context]} ${file.path}`;
                  const slash = file.path.lastIndexOf("/");
                  return (
                    <div
                      key={file.key}
                      className={cn(
                        "group flex items-center gap-1 border-s-2 pr-1",
                        active
                          ? "border-primary bg-primary/10"
                          : "border-transparent hover:bg-accent/50"
                      )}
                    >
                      <button
                        type="button"
                        title={file.path}
                        aria-label={`${label}${done ? ", reviewed" : ""}${notes ? `, ${notes} ${notes === 1 ? "note" : "notes"}` : ""}`}
                        aria-current={active ? "true" : undefined}
                        className="flex min-h-11 min-w-0 flex-1 items-center gap-2 p-2 text-start text-sm focus-visible:outline-offset-[-2px]"
                        data-review-file=""
                        onKeyDown={(event) => {
                          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                          event.preventDefault();
                          const rows = Array.from(
                            list.current?.querySelectorAll<HTMLButtonElement>(
                              "[data-review-file]"
                            ) ?? []
                          );
                          rows[
                            rows.indexOf(event.currentTarget) + (event.key === "ArrowDown" ? 1 : -1)
                          ]?.focus();
                        }}
                        onClick={() => onSelect(file)}
                      >
                        {done ? (
                          <CheckCircle2 className="size-4 shrink-0 text-primary" />
                        ) : (
                          <Circle className="size-4 shrink-0 text-muted-foreground" />
                        )}
                        <span className="flex min-w-0 flex-1 flex-col">
                          <bdi className="truncate font-medium">{file.path.slice(slash + 1)}</bdi>
                          {(slash !== -1 || file.origPath) && (
                            <bdi className="truncate text-xs text-muted-foreground">
                              {file.origPath ? `from ${file.origPath}` : file.path.slice(0, slash)}
                            </bdi>
                          )}
                        </span>
                        {notes && (
                          <span className="flex items-center gap-1 text-xs text-primary">
                            <MessageSquare className="size-3" />
                            {notes}
                          </span>
                        )}
                        {file.stat && !file.stat.binary && (
                          <span className="font-mono text-xs tabular-nums">
                            +{file.stat.additions} −{file.stat.deletions}
                          </span>
                        )}
                        <span className="font-mono text-xs text-muted-foreground">
                          {file.status}
                        </span>
                      </button>
                      {editable && (
                        <button
                          type="button"
                          disabled={busy}
                          aria-label={`${action} ${file.path}`}
                          title={action}
                          className="grid size-11 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50 md:size-8"
                          onClick={() => onStage(stagePaths(file), stage)}
                        >
                          {stage ? <Plus className="size-4" /> : <Minus className="size-4" />}
                        </button>
                      )}
                    </div>
                  );
                })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
