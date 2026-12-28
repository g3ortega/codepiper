import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  FileDiff as FileDiffIcon,
  History,
  MessageSquarePlus,
  RefreshCw,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { BranchSelector } from "./BranchSelector";
import { CommitList } from "./CommitList";
import { DiffViewer } from "./DiffViewer";
import { FileTree } from "./FileTree";
import { NoteEditor, ReviewNotes } from "./ReviewNotes";
import {
  type Anchor,
  comparisonLabel,
  parseBase,
  type ReviewFile,
  type ReviewNote,
  refLabel,
} from "./review";
import { checkVersions, type FileDiff, readDiff } from "./reviewData";
import { type Source, useGitFiles } from "./useGitFiles";

interface GitViewProps {
  sessionId: string;
  active: boolean;
}

interface Selection {
  refresh: number;
  file: ReviewFile;
  diff: FileDiff;
  stale?: boolean;
}

function storedBase(sessionId: string) {
  try {
    return localStorage.getItem(`codepiper:git:baseBranch:${sessionId}`) || undefined;
  } catch {
    return undefined;
  }
}

export function GitView({ sessionId, active }: GitViewProps) {
  const [params, setParams] = useSearchParams();
  const requested = parseBase(params.get("base"));
  const [source, setSource] = useState<Source>(() => ({
    kind: "changes",
    base: requested ?? storedBase(sessionId),
  }));
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState<ReviewFile>();
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [loaded, setLoaded] = useState<Selection>();
  const [failed, setFailed] = useState<string>();
  const [reviewed, setReviewed] = useState(new Map<string, string>());
  const [notes, setNotes] = useState<ReviewNote[]>([]);
  const [editing, setEditing] = useState<ReviewNote>();
  const nextId = useRef(0);
  const [staging, setStaging] = useState(false);
  const [inline, setInline] = useState(() => window.matchMedia("(max-width: 1023px)").matches);
  const { status, branches, commits, logError, loading, pending, error, files } = useGitFiles(
    { sessionId, active },
    source,
    refresh
  );
  const base = source.kind === "changes" ? source.base : undefined;
  const index = files.findIndex((file) => file.key === selected?.key);
  const visible = !(error || pending) && index >= 0 && active ? selected : undefined;
  const current =
    visible && loaded?.file === visible && loaded.refresh === refresh && !loaded.stale
      ? loaded
      : undefined;
  const noteCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { file } of notes) counts.set(file.key, (counts.get(file.key) ?? 0) + 1);
    return counts;
  }, [notes]);

  const selectSource = useCallback(
    (next: Source) => {
      setSource(next);
      setSelected(undefined);
      if (params.has("base")) {
        const updated = new URLSearchParams(params);
        updated.delete("base");
        setParams(updated, { replace: true });
      }
      if (next.kind !== "changes") return;
      const key = `codepiper:git:baseBranch:${sessionId}`;
      try {
        if (next.base) localStorage.setItem(key, next.base);
        else localStorage.removeItem(key);
      } catch {
        // Branch selection can still be used without browser storage.
      }
    },
    [params, sessionId, setParams]
  );

  useEffect(() => {
    if (!(requested && active)) return;
    setSource({ kind: "changes", base: requested });
    setSelected(undefined);
  }, [requested, active]);

  useEffect(() => {
    if (
      active &&
      base &&
      !parseBase(base) &&
      branches.length &&
      (!branches.includes(base) || base === status?.branch)
    ) {
      selectSource({ kind: "changes" });
      toast.info("The comparison branch is no longer available.");
    }
  }, [active, base, branches, status?.branch, selectSource]);

  const onChecked = useCallback((versions: Map<string, string | null>) => {
    setLoaded((current) => {
      if (
        !(current && versions.has(current.file.key)) ||
        current.diff.version === versions.get(current.file.key)
      ) {
        return current;
      }
      return { ...current, stale: true };
    });
    setReviewed((previous) => {
      const updated = new Map(previous);
      for (const [key, version] of versions) {
        if (version !== previous.get(key)) updated.delete(key);
      }
      return updated.size === previous.size ? previous : updated;
    });
  }, []);

  useEffect(() => {
    setLoaded(undefined);
    setFailed(undefined);
    if (!visible) return;
    let cancelled = false;
    void readDiff(sessionId, visible).then(
      (diff) => {
        if (cancelled) return;
        setLoaded({ file: visible, diff, refresh });
        onChecked(new Map([[visible.key, diff.version]]));
      },
      () => {
        if (!cancelled) setFailed(visible.key);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [sessionId, visible, onChecked, refresh]);

  const checks = useRef(0);
  useEffect(() => {
    if (!active) return;
    return () => {
      checks.current++;
    };
  }, [active]);

  const refreshView = () => {
    const id = ++checks.current;
    const cancelled = () => id !== checks.current;
    setRefresh((n) => n + 1);
    const checked = files.filter((file) => reviewed.has(file.key) && file.key !== visible?.key);
    if (!checked.length) return;
    void checkVersions(sessionId, checked, cancelled).then(
      (versions) => {
        if (!cancelled()) onChecked(versions);
      },
      () => {
        if (!cancelled()) toast.error("Could not recheck reviewed files.");
      }
    );
  };

  const stageFiles = async (paths: string[], stage: boolean) => {
    if (staging) return;
    checks.current++;
    setStaging(true);
    try {
      if (stage) await api.stageFiles(sessionId, paths);
      else await api.unstageFiles(sessionId, paths);
      setRefresh((n) => n + 1);
      toast.success(stage ? "Changes staged" : "Changes unstaged");
    } catch {
      toast.error(stage ? "Could not stage changes" : "Could not unstage changes");
    } finally {
      setStaging(false);
    }
  };

  if (!active) return null;

  const selectFile = (file: ReviewFile) => {
    if (!selected && document.activeElement instanceof HTMLElement)
      opener.current = document.activeElement;
    setSelected({ ...file });
    requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
  };
  const backToFiles = () => {
    setSelected(undefined);
    requestAnimationFrame(() => opener.current?.focus());
  };
  const addNote = (anchor: Anchor) => {
    if (!current) return;
    setEditing({
      id: ++nextId.current,
      file: current.file,
      version: current.diff.version,
      lines: current.diff.lines,
      anchor,
      text: "",
    });
  };
  const committed = source.kind === "commits";
  const done = current && reviewed.get(current.file.key) === current.diff.version;
  const fileNotes = current
    ? notes.filter((n) => n.file.key === current.file.key && n.version === current.diff.version)
    : [];
  return (
    <section className="flex h-full min-h-[19rem] min-w-0 flex-col" aria-label="Git review">
      <div className="flex flex-wrap items-center gap-1 border-b bg-muted/20 p-2 md:gap-2 md:px-3">
        <div className="flex items-center rounded-lg border bg-muted/30 p-0.5">
          <button
            type="button"
            aria-pressed={!(committed || base)}
            className="min-h-10 rounded-md px-1.5 text-xs sm:px-2 font-medium text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground md:min-h-8"
            onClick={() => selectSource({ kind: "changes" })}
          >
            Changes
          </button>
          <button
            type="button"
            aria-pressed={committed}
            className="min-h-10 rounded-md px-1.5 text-xs sm:px-2 font-medium text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground md:min-h-8"
            onClick={() => selectSource({ kind: "commits" })}
          >
            <History className="mr-1 hidden size-3.5 sm:inline" />
            Commits
          </button>
        </div>
        <div className="shrink-0">
          <BranchSelector
            branches={branches}
            currentBranch={status?.branch ?? ""}
            selectedBase={base}
            onSelectBase={(base) => selectSource({ kind: "changes", base })}
          />
        </div>
        <button
          type="button"
          className="ms-auto grid size-11 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground md:size-9"
          aria-label="Refresh changes"
          title="Refresh changes"
          disabled={loading}
          onClick={refreshView}
        >
          <RefreshCw className={cn("size-4", loading && "motion-safe:animate-spin")} />
        </button>
        <ReviewNotes
          sessionId={sessionId}
          notes={notes}
          current={current}
          onEdit={setEditing}
          onRemove={(id) => setNotes(notes.filter((note) => note.id !== id))}
          onChecked={onChecked}
        />
      </div>
      {editing && (
        <NoteEditor
          key={editing.id}
          note={editing}
          onClose={() => setEditing(undefined)}
          onSave={(note) => {
            setNotes((existing) =>
              existing.some((n) => n.id === note.id)
                ? existing.map((n) => (n.id === note.id ? note : n))
                : [...existing, note]
            );
            setEditing(undefined);
          }}
        />
      )}
      {error || (!status && loading) ? (
        <div className="mx-auto max-w-md p-5 text-center text-sm text-muted-foreground">
          {error ? (
            <>
              <p role="alert" className="mb-3 break-all">
                {error}
              </p>
              <Button variant="outline" onClick={refreshView}>
                Retry
              </Button>
            </>
          ) : (
            "Loading Git changes…"
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <div
            className={cn(
              "w-full shrink-0 flex-col border-e md:w-64 lg:w-72 xl:w-80",
              selected ? "hidden md:flex" : "flex"
            )}
          >
            {base && (
              <p className="break-all border-b p-3 text-sm">
                <span className="font-mono">
                  {refLabel(base)}…{status?.branch}
                </span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  Committed changes since the common ancestor
                </span>
              </p>
            )}
            {committed && (
              <div className={cn("flex min-h-0 flex-col", source.commit && "max-h-[40%] border-b")}>
                {logError ? (
                  <p className="p-3 text-sm" role="alert">
                    Could not load commits. Refresh to retry.
                  </p>
                ) : (
                  <CommitList
                    commits={commits}
                    selectedCommit={source.commit ?? null}
                    onSelectCommit={(commit) => selectSource({ kind: "commits", commit })}
                  />
                )}
              </div>
            )}
            {pending ? (
              <p className="p-3 text-sm">Comparing files…</p>
            ) : files.length ? (
              <FileTree
                key={source.kind === "changes" ? (base ?? " ") : source.commit}
                files={files}
                selected={selected?.key}
                reviewed={reviewed}
                noteCounts={noteCounts}
                onSelect={selectFile}
                onStage={stageFiles}
                busy={staging || loading}
              />
            ) : !committed || source.commit ? (
              <p className="p-4 text-center text-sm text-muted-foreground">
                {base || committed ? "No files changed in this comparison." : "Clean working tree"}
              </p>
            ) : null}
          </div>
          <div className={cn("min-w-0 flex-1 flex-col", selected ? "flex" : "hidden md:flex")}>
            {selected ? (
              <>
                <div className="flex flex-wrap items-center gap-2 border-b bg-card/50 px-2 py-1.5">
                  <button
                    type="button"
                    className="grid size-11 place-items-center md:hidden"
                    aria-label="Back to files"
                    onClick={backToFiles}
                  >
                    <ArrowLeft className="size-4" />
                  </button>
                  <div className="min-w-[min(6rem,100%)] flex-1">
                    <h3
                      ref={heading}
                      tabIndex={-1}
                      className="max-h-16 overflow-auto break-all font-mono text-sm"
                    >
                      {selected.origPath && (
                        <>
                          <bdi>{selected.origPath}</bdi> →{" "}
                        </>
                      )}
                      <bdi>{selected.path}</bdi>
                    </h3>
                    <p className="max-h-10 overflow-auto break-all text-xs text-muted-foreground">
                      {comparisonLabel(selected)}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label="Previous file"
                      className="grid size-11 place-items-center rounded hover:bg-accent disabled:opacity-35 md:size-8"
                      disabled={index <= 0}
                      onClick={() => selectFile(files[index - 1])}
                    >
                      <ChevronLeft className="size-4" />
                    </button>
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {index + 1}/{files.length}
                    </span>
                    <button
                      type="button"
                      aria-label="Next file"
                      className="grid size-11 place-items-center rounded hover:bg-accent disabled:opacity-35 md:size-8"
                      disabled={index < 0 || index + 1 >= files.length}
                      onClick={() => selectFile(files[index + 1])}
                    >
                      <ChevronRight className="size-4" />
                    </button>
                  </div>
                </div>
                {current ? (
                  <>
                    <div className="flex flex-wrap items-center gap-1.5 border-b px-2 py-1">
                      {current.diff.kind === "text" && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="min-h-11 px-2 sm:px-3 md:min-h-9"
                          onClick={() => setInline(!inline)}
                        >
                          {inline ? "Split" : "Unified"}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        className="ms-auto min-h-11 gap-1.5 px-2 sm:px-3 md:min-h-9"
                        onClick={() => addNote({ side: "file" })}
                      >
                        <MessageSquarePlus className="hidden size-4 min-[350px]:inline" />
                        Add note
                      </Button>
                      <Button
                        size="sm"
                        variant={done ? "secondary" : "default"}
                        aria-pressed={!!done}
                        className="min-h-11 gap-1.5 px-2 sm:px-3 md:min-h-9"
                        onClick={() => {
                          const next = new Map(reviewed);
                          if (!done) next.set(current.file.key, current.diff.version);
                          else next.delete(current.file.key);
                          setReviewed(next);
                        }}
                      >
                        {done && <Check className="size-4" />}
                        {done ? "Reviewed" : "Mark reviewed"}
                      </Button>
                    </div>
                    <div className="min-h-24 flex-1">
                      <DiffViewer
                        key={current.file.key + current.diff.version}
                        path={current.file.path}
                        diff={current.diff}
                        inline={inline}
                        notes={fileNotes}
                        onNote={addNote}
                      />
                    </div>
                    <div className="max-h-[25%] overflow-auto border-t px-3 text-xs text-muted-foreground">
                      {fileNotes.map((note) => (
                        <button
                          key={note.id}
                          type="button"
                          className="block w-full truncate py-2 text-start hover:text-foreground"
                          onClick={() => setEditing(note)}
                        >
                          {note.anchor.side === "file"
                            ? "File"
                            : `${note.anchor.side} L${note.anchor.start}`}{" "}
                          · {note.text}
                        </button>
                      ))}
                      {!fileNotes.length && current.diff.kind === "text" && (
                        <p className="hidden py-2 md:block">
                          Choose a line number or select lines and press ⌘ / Ctrl + Enter to add a
                          note.
                        </p>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="m-auto p-5 text-center text-sm text-muted-foreground">
                    {failed === selected.key || (loaded?.file === visible && loaded?.stale) ? (
                      <>
                        <p role="alert" className="mb-3">
                          {loaded?.stale
                            ? "This file changed. Refresh before adding more notes."
                            : "Could not read this change. Refresh to retry."}
                        </p>
                        <Button variant="outline" onClick={refreshView}>
                          Retry
                        </Button>
                      </>
                    ) : visible || pending ? (
                      "Loading diff…"
                    ) : (
                      <p role="status">
                        This change is no longer listed. Your notes are still available.
                      </p>
                    )}
                  </div>
                )}
              </>
            ) : (
              <div className="m-auto max-w-md p-6 text-center">
                <FileDiffIcon className="mx-auto mb-4 size-10 text-muted-foreground" />
                <h2 className="text-lg font-semibold">
                  {committed && !source.commit ? "Select a commit" : "Review changes"}
                </h2>
                <p className="mt-2 text-sm text-muted-foreground">
                  Open a file, add notes to lines and copy one feedback prompt for your agent.
                </p>
                {files.length > 0 && (
                  <Button className="mt-4" variant="outline" onClick={() => selectFile(files[0])}>
                    Open first file
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
