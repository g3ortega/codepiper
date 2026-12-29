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
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { type ApiError, api } from "@/lib/api";
import { cn, isActiveSession } from "@/lib/utils";
import type { Session } from "@/types/api";
import { BranchSelector } from "./BranchSelector";
import { CommitList } from "./CommitList";
import { DiffViewer } from "./DiffViewer";
import { FileTree } from "./FileTree";
import { useReviewDraft } from "./ReviewDraftProvider";
import { NoteEditor, ReviewNotes } from "./ReviewNotes";
import {
  type Anchor,
  comparisonLabel,
  expectedHashes,
  modeChange,
  parseBase,
  type ReviewFile,
  type ReviewNote,
  refLabel,
  type Status,
  workingFiles,
} from "./review";
import { checkVersions, type FileDiff, readDiff } from "./reviewData";
import {
  dropStaleMarks,
  emptyReview,
  recordSend,
  reviewTargets,
  saveNote,
  startDraft,
} from "./reviewDraft";
import { type Source, useGitFiles } from "./useGitFiles";

interface GitViewProps {
  session: Session;
  active: boolean;
}

function storedBase(sessionId: string) {
  try {
    return localStorage.getItem(`codepiper:git:baseBranch:${sessionId}`) || undefined;
  } catch {
    return undefined;
  }
}

export function GitView({ session, active: tabActive }: GitViewProps) {
  const sessionId = session.id;
  const [foreground, setForeground] = useState(() => !document.hidden);
  useEffect(() => {
    const update = () => setForeground(!document.hidden);
    const hide = () => setForeground(false);
    document.addEventListener("visibilitychange", update);
    window.addEventListener("pageshow", update);
    window.addEventListener("pagehide", hide);
    return () => {
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("pageshow", update);
      window.removeEventListener("pagehide", hide);
    };
  }, []);
  const active = tabActive && foreground;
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
  const [loaded, setLoaded] = useState<{ file: ReviewFile; diff: FileDiff }>();
  const [failed, setFailed] = useState<string>();
  const [review, updateReview] = useReviewDraft(session);
  const { notes, draft } = review;
  const [editorOpen, setEditorOpen] = useState(false);
  const [validation, setValidation] = useState<"pending" | "ready" | "failed">("pending");
  const [versions, setVersions] = useState(new Map<string, string | null>());
  const reviewed = validation === "ready" || !review.reviewed.size ? review.reviewed : undefined;
  const outdatedDraft =
    draft &&
    versions.has(draft.note.file.key) &&
    versions.get(draft.note.file.key) !== draft.note.version;
  const [staging, setStaging] = useState(false);
  const [inline, setInline] = useState(() => window.matchMedia("(max-width: 1023px)").matches);
  const { status, reload, branches, commits, logError, loading, pending, files, ...errors } =
    useGitFiles({ sessionId, active }, source, refresh);
  const error = errors.comparisonError ?? (status ? undefined : errors.statusError);
  const base = source.kind === "changes" ? source.base : undefined;
  const index = files.findIndex((file) => file.key === selected?.key);
  // After a commit or a rename, Git lists the same path as another change.
  const latest = files[index] ?? files.find((file) => file.path === selected?.path);
  const current = loaded?.file === selected ? loaded : undefined;
  const mode = current && modeChange(current.diff.version);
  const unlisted = !!selected && index < 0 && !pending;
  const outdated =
    unlisted ||
    (current &&
      versions.has(current.file.key) &&
      versions.get(current.file.key) !== current.diff.version);
  const fileNotes = useMemo(
    () =>
      current
        ? notes.filter((n) => n.file.key === current.file.key && n.version === current.diff.version)
        : [],
    [current, notes]
  );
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
    if (!requested) return;
    setSource({ kind: "changes", base: requested });
    setSelected(undefined);
  }, [requested]);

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

  const onChecked = useCallback(
    (versions: Map<string, string | null>) => {
      setVersions((previous) => new Map([...previous, ...versions]));
      updateReview((review) => dropStaleMarks(review, versions));
    },
    [updateReview]
  );

  // The last version on disk of each file that this person opened or marked.
  const [read] = useState(
    () =>
      new Map(
        [...review.reviewed.values()].flatMap(({ file, version }) =>
          file.context === "unstaged" || file.context === "untracked"
            ? [[file.path, version] as const]
            : []
        )
      )
  );
  const stamps = useRef(new Map<string, string | undefined>());

  useEffect(() => {
    setLoaded(undefined);
    setFailed(undefined);
    if (!selected) return;
    let cancelled = false;
    void readDiff(sessionId, selected).then(
      (diff) => {
        if (cancelled) return;
        const { key, context, path, stamp } = selected;
        setLoaded({ file: selected, diff });
        if (context === "unstaged" || context === "untracked") read.set(path, diff.version);
        stamps.current.set(key, stamp);
        onChecked(new Map([[key, diff.version]]));
      },
      (error) => {
        if (!cancelled) setFailed(error.message);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [sessionId, selected, onChecked, read]);

  // Hash a file again only when Git or its stamp says that it could have changed.
  const checkMoved = useEffectEvent(async (status: Status, cancelled: () => boolean) => {
    const now = new Map(workingFiles(status).map((file) => [file.key, file.stamp ?? ""]));
    const stampOf = (file: ReviewFile) => (file.base ? status.head : now.get(file.key));
    const moved = [...reviewTargets(review), ...(current ? [current.file] : [])].filter(
      (file) =>
        file.context !== "commit" &&
        !(stamps.current.has(file.key) && stamps.current.get(file.key) === stampOf(file))
    );
    try {
      const versions = await checkVersions(sessionId, moved);
      if (cancelled()) return;
      for (const file of moved) stamps.current.set(file.key, stampOf(file));
      onChecked(versions);
      setValidation("ready");
    } catch {
      if (!cancelled()) setValidation("failed");
    }
  });
  useEffect(() => {
    if (!active) {
      setEditorOpen(false);
      setValidation("pending");
    }
    if (!(active && status) || loading) return;
    let cancelled = false;
    void checkMoved(status, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [active, status, loading]);

  const refreshView = () => {
    stamps.current.clear();
    setValidation("pending");
    setRefresh((n) => n + 1);
    setSelected((file) => file && { ...file });
    reload();
  };

  const stageFiles = async (paths: string[], stage: boolean) => {
    if (staging) return;
    setStaging(true);
    try {
      if (stage) await api.stageFiles(sessionId, paths, expectedHashes(paths, read));
      else await api.unstageFiles(sessionId, paths);
      toast.success(stage ? "Changes staged" : "Changes unstaged");
    } catch (error) {
      const { message, response } = error as ApiError;
      const changed = (response as { changed?: string[] } | undefined)?.changed;
      toast.error(stage ? "Could not stage changes" : "Could not unstage changes", {
        description: changed ? `${message} ${changed.join(", ")}` : message,
      });
    } finally {
      setStaging(false);
      reload();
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
  const editNote = (note: ReviewNote) => {
    updateReview((review) => (review.draft ? review : { ...review, draft: startDraft(note) }));
    setEditorOpen(true);
  };
  const addNote = (anchor: Anchor) => {
    if (!current || outdated || draft) return;
    editNote({
      id: notes.reduce((max, note) => Math.max(max, note.id), 0) + 1,
      file: current.file,
      version: current.diff.version,
      lines: current.diff.lines,
      anchor,
      text: "",
    });
  };
  const committed = source.kind === "commits";
  const done = current && reviewed?.get(current.file.key)?.version === current.diff.version;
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
          running={isActiveSession(session)}
          notes={notes}
          current={current}
          reviewedCount={review.reviewed.size}
          hasDraft={!!draft}
          onResume={() => setEditorOpen(true)}
          onEdit={editNote}
          onClear={() => {
            updateReview(() => emptyReview);
            refreshView();
          }}
          onRemove={(id) =>
            updateReview((review) => ({
              ...review,
              notes: review.notes.filter((note) => note.id !== id),
            }))
          }
          onSend={(ids, sent) => updateReview((review) => recordSend(review, ids, sent))}
          onChecked={onChecked}
        />
      </div>
      {draft &&
        (editorOpen ? (
          <NoteEditor
            key={draft.note.id}
            draft={draft}
            outdated={!!outdatedDraft}
            onChange={(draft) => updateReview((review) => ({ ...review, draft }))}
            onPause={() => setEditorOpen(false)}
            onClose={() => {
              updateReview((review) => ({ ...review, draft: undefined }));
              setEditorOpen(false);
            }}
            onSave={(note) => {
              updateReview((review) => saveNote(review, note));
              setEditorOpen(false);
            }}
          />
        ) : (
          <div className="flex items-center gap-2 border-b bg-muted/30 px-3 py-1 text-sm">
            <span className="min-w-0 flex-1 truncate">
              Draft · <bdi>{draft.note.file.path}</bdi>
            </span>
            <Button size="sm" variant="outline" onClick={() => setEditorOpen(true)}>
              Resume draft
            </Button>
          </div>
        ))}
      {status && errors.statusError && (
        <p role="alert" className="break-all border-b p-2 text-sm">
          Couldn't read the latest changes. {errors.statusError}
        </p>
      )}
      {validation === "failed" && (review.reviewed.size > 0 || notes.length > 0 || draft) && (
        <p role="alert" className="border-b p-2 text-sm">
          Couldn't verify the review. Marks are hidden until the files are checked.{" "}
          <button type="button" className="underline" onClick={refreshView}>
            Check again
          </button>
        </p>
      )}
      {validation === "pending" && review.reviewed.size > 0 && (
        <p role="status" className="border-b p-2 text-sm">
          Checking reviewed files…
        </p>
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
                      {current?.diff.kind === "text" &&
                        current.diff.link &&
                        " · Symbolic link. Its text is the path it points to."}
                      {mode && ` · ${mode}`}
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
                {outdated && (
                  <div
                    role="status"
                    className="flex flex-wrap items-center gap-2 border-b bg-muted/30 px-3 py-1 text-sm"
                  >
                    <span className="min-w-0 flex-1">
                      {unlisted
                        ? "This change is no longer listed. Your notes are still available."
                        : "This file changed after you opened it."}
                    </span>
                    {latest && (
                      <Button size="sm" variant="outline" onClick={() => selectFile(latest)}>
                        Load the new version
                      </Button>
                    )}
                  </div>
                )}
                {current ? (
                  <>
                    {!outdated && (
                      <div className="flex flex-wrap items-center gap-1.5 border-b px-2 py-1">
                        <Button
                          size="sm"
                          variant="outline"
                          className="min-h-11 gap-1.5 px-2 sm:px-3 md:min-h-9"
                          disabled={!!draft}
                          onClick={() => addNote({ side: "file" })}
                        >
                          <MessageSquarePlus className="hidden size-4 min-[350px]:inline" />
                          Add note
                        </Button>
                        <Button
                          size="sm"
                          variant={done ? "secondary" : "default"}
                          aria-pressed={!!done}
                          disabled={validation !== "ready" && review !== emptyReview}
                          className="min-h-11 gap-1.5 px-2 sm:px-3 md:min-h-9"
                          onClick={() => {
                            const file = current.file;
                            const version = current.diff.version;
                            updateReview((review) => {
                              const reviewed = new Map(review.reviewed);
                              if (!done) reviewed.set(file.key, { file, version });
                              else reviewed.delete(file.key);
                              return { ...review, reviewed };
                            });
                          }}
                        >
                          {done && <Check className="size-4" />}
                          {done ? "Reviewed" : "Mark reviewed"}
                        </Button>
                      </div>
                    )}
                    <div className="min-h-40 flex-1">
                      <DiffViewer
                        key={current.file.key + current.diff.version}
                        sessionId={sessionId}
                        file={current.file}
                        diff={current.diff}
                        inline={inline}
                        toggleLayout={() => setInline(!inline)}
                        hasDraft={!!draft}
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
                          disabled={!!draft}
                          onClick={() => editNote(note)}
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
                    {failed ? (
                      <>
                        <p role="alert" className="mb-3">
                          Could not read this change. {failed}
                        </p>
                        <Button variant="outline" onClick={refreshView}>
                          Retry
                        </Button>
                      </>
                    ) : (
                      "Loading diff…"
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
                  Open a file, add notes to lines and send them to your agent as one prompt.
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
