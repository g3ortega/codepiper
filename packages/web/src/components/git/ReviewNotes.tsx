import { Check, ClipboardCopy, MessageSquare, Pencil, Send, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { api, mayHaveArrived } from "@/lib/api";
import {
  type Anchor,
  anchorLabel,
  buildPrompt,
  comparisonLabel,
  isValidAnchor,
  type ReviewFile,
  type ReviewNote,
} from "./review";
import { checkVersions, type FileDiff } from "./reviewData";
import type { NoteDraft } from "./reviewDraft";

interface EditorProps {
  draft: NoteDraft;
  outdated: boolean;
  onChange: (draft: NoteDraft) => void;
  onSave: (note: ReviewNote) => void;
  onClose: () => void;
  onPause: () => void;
}

export function NoteEditor({ draft, outdated, onChange, onSave, onClose, onPause }: EditorProps) {
  const { note, text, side, from, to } = draft;
  const [confirm, setConfirm] = useState(false);
  const anchor: Anchor =
    side === "file" ? { side } : { side, start: Number(from), end: Number(to || from) };
  const valid = isValidAnchor(anchor, note.lines);
  const field = useRef<HTMLTextAreaElement>(null);
  const opener = useRef(document.activeElement);
  const change = (fields: Partial<Omit<NoteDraft, "note">>) => {
    setConfirm(false);
    onChange({ ...draft, ...fields });
  };
  const cancel = () => {
    const moved = JSON.stringify(anchor) !== JSON.stringify(note.anchor);
    if (text !== note.text || (text.trim() && moved)) setConfirm(true);
    else onClose();
  };
  const save = () => {
    if (valid && text.trim()) onSave({ ...note, anchor, text: text.trim() });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <DialogContent
        className="max-h-[95dvh] grid-cols-1 overflow-y-auto p-4 sm:p-6"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          field.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (opener.current instanceof HTMLElement && opener.current.isConnected) {
            event.preventDefault();
            opener.current.focus();
          }
        }}
      >
        <div className="min-w-0">
          <DialogTitle>{note.text ? "Edit review note" : "Add review note"}</DialogTitle>
          <DialogDescription className="mt-1 break-all">
            <bdi className="font-mono">{note.file.path}</bdi>
            <br />
            {comparisonLabel(note.file)}
          </DialogDescription>
        </div>
        <div className="flex flex-wrap gap-3 text-sm">
          <label className="flex-1">
            Attach to
            <select
              className="mt-1 block min-h-11 w-full rounded-md border bg-background px-2"
              value={side}
              onChange={(event) => change({ side: event.target.value as Anchor["side"] })}
            >
              <option value="file">Whole file</option>
              {note.lines.old > 0 && <option value="old">Old lines</option>}
              {note.lines.new > 0 && <option value="new">New lines</option>}
            </select>
          </label>
          {side !== "file" && (
            <>
              <label>
                From
                <input
                  type="number"
                  min={1}
                  max={note.lines[side]}
                  value={from}
                  inputMode="numeric"
                  onChange={(event) => change({ from: event.target.value })}
                  className="mt-1 block min-h-11 w-20 rounded-md border bg-background px-2"
                />
              </label>
              <label>
                To
                <input
                  type="number"
                  min={1}
                  max={note.lines[side]}
                  value={to}
                  inputMode="numeric"
                  placeholder={from}
                  onChange={(event) => change({ to: event.target.value })}
                  className="mt-1 block min-h-11 w-20 rounded-md border bg-background px-2"
                />
              </label>
              <p
                className="w-full text-xs text-muted-foreground"
                role={valid ? undefined : "alert"}
              >
                {valid
                  ? `${anchorLabel(anchor)} of ${note.lines[side]}`
                  : `Use whole line numbers from 1 to ${note.lines[side]} in ascending order.`}
              </p>
            </>
          )}
        </div>
        <label className="text-sm">
          Feedback for the agent
          <textarea
            ref={field}
            className="mt-1 block min-h-28 w-full resize-y rounded-md border bg-background p-3 text-base"
            value={text}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => change({ text: event.target.value })}
            onKeyDown={(event) => {
              if (
                (event.ctrlKey || event.metaKey) &&
                event.key === "Enter" &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                save();
              }
            }}
          />
        </label>
        {outdated && (
          <p role="status" className="text-sm">
            This file changed. Saving keeps the original target. Check the new version before
            attaching this note.
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Pause to switch sessions. This tab keeps your draft until you reload or sign out.
        </p>
        {confirm ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <p className="w-full text-sm" role="alert">
              Discard your unsaved changes?
            </p>
            <Button
              variant="ghost"
              onClick={() => {
                setConfirm(false);
                field.current?.focus();
              }}
            >
              Keep editing
            </Button>
            <Button variant="destructive" onClick={onClose}>
              Discard changes
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="mr-auto hidden text-xs text-muted-foreground sm:inline">
              ⌘ / Ctrl + Enter to save
            </span>
            <Button variant="ghost" onClick={cancel}>
              Cancel
            </Button>
            <Button variant="outline" onClick={onPause}>
              Pause
            </Button>
            <Button disabled={!(valid && text.trim())} onClick={save}>
              Save note
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

interface ReviewProps {
  sessionId: string;
  running: boolean;
  notes: ReviewNote[];
  current?: { file: ReviewFile; diff: FileDiff };
  hasDraft: boolean;
  reviewedCount: number;
  onResume: () => void;
  onClear: () => void;
  onEdit: (note: ReviewNote) => void;
  onRemove: (id: number) => void;
  onSend: (ids: number[], sent: ReviewNote["sent"]) => void;
  onChecked: (versions: Map<string, string | null>) => void;
}

export function ReviewNotes(props: ReviewProps) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          size="sm"
          variant={props.notes.length ? "default" : "outline"}
          aria-label={`Notes (${props.notes.length})`}
          className="min-h-11 min-w-11 gap-1.5 px-2 sm:px-3 md:min-h-9"
        >
          <MessageSquare className="size-4" />
          <span className="hidden sm:inline">Notes ({props.notes.length})</span>
          <span className="sm:hidden">{props.notes.length}</span>
        </Button>
      </DialogTrigger>
      {open && (
        <Summary
          {...props}
          onClear={() => {
            props.onClear();
            setOpen(false);
          }}
        />
      )}
    </Dialog>
  );
}

function Summary({
  sessionId,
  running,
  notes,
  current,
  hasDraft,
  reviewedCount,
  onResume,
  onClear,
  onEdit,
  onRemove,
  onSend,
  onChecked,
}: ReviewProps) {
  const [clearing, setClearing] = useState(false);
  const [versions, setVersions] = useState(new Map<string, string | null>());
  const [state, setState] = useState<
    "checking" | "ready" | "error" | "copied" | "manual" | "changed"
  >("checking");
  const [preview, setPreview] = useState(false);
  const [sending, setSending] = useState(false);
  const [remove, setRemove] = useState<number>();
  const [reload, setReload] = useState(0);
  const generation = useRef(0);
  const promptField = useRef<HTMLTextAreaElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload checks again.
  useEffect(() => {
    const id = ++generation.current;
    const cancelled = () => generation.current !== id || document.hidden;
    setState("checking");
    void checkVersions(
      sessionId,
      notes.map((n) => n.file)
    ).then(
      (results) => {
        if (cancelled()) return;
        setVersions(results);
        onChecked(results);
        setState("ready");
      },
      () => {
        if (!cancelled()) setState("error");
      }
    );
    return () => {
      generation.current++;
    };
  }, [sessionId, notes, onChecked, reload]);

  const isCurrent = (note: ReviewNote, results = versions) =>
    !results.has(note.file.key) || results.get(note.file.key) === note.version;
  const upToDate = notes.filter((note) => isCurrent(note));
  const ready = upToDate.filter((note) => note.sent !== "sent");
  const unconfirmed = ready.some((note) => note.sent);
  const busy = state === "checking";
  const valid = !busy && state !== "error";
  const canPreview = valid && !hasDraft && ready.length > 0;
  const prompt = preview && canPreview ? buildPrompt(ready) : "";

  useEffect(() => {
    if (state === "manual") promptField.current?.select();
  }, [state]);

  // The outcome belongs to the review, so it is recorded even after this dialog closes.
  async function send() {
    const ids = ready.map((note) => note.id);
    setSending(true);
    onSend(ids, "unconfirmed");
    try {
      await api.sendText(sessionId, { text: prompt, newline: true });
      onSend(ids, "sent");
      setPreview(false);
      toast.success("Review notes sent");
    } catch (error) {
      if (!mayHaveArrived(error)) onSend(ids, undefined);
      toast.error("Could not send the review notes", {
        description: (error as Error).message,
        duration: 15_000,
      });
    } finally {
      setSending(false);
    }
  }

  async function checkAndProceed(action: "preview" | "copy" | "send") {
    if (
      action === "send" &&
      unconfirmed &&
      !window.confirm("Check the terminal first. Send another copy of these notes?")
    )
      return;
    const id = ++generation.current;
    const cancelled = () => generation.current !== id || document.hidden;
    setState("checking");
    try {
      const results = await checkVersions(
        sessionId,
        notes.map((n) => n.file)
      );
      if (cancelled()) return;
      onChecked(results);
      setVersions(results);
      if (notes.some((note) => isCurrent(note) !== isCurrent(note, results))) {
        setState("changed");
        setPreview(false);
        return;
      }
    } catch {
      if (!cancelled()) {
        setState("error");
        setPreview(false);
      }
      return;
    }
    if (action === "preview") {
      setState("ready");
      setPreview(true);
      return;
    }
    if (action === "send") {
      setState("ready");
      await send();
      return;
    }
    try {
      await navigator.clipboard.writeText(prompt);
      if (!cancelled()) setState("copied");
    } catch {
      if (cancelled()) return;
      setState("manual");
    }
  }

  return (
    <DialogContent className="max-h-[94dvh] grid-cols-1 grid-rows-[auto_minmax(6rem,1fr)_auto] overflow-auto p-4 sm:max-w-xl sm:p-6">
      <div>
        <DialogTitle>{preview ? "Feedback prompt" : "Review notes"}</DialogTitle>
        <DialogDescription className="mt-1">
          {preview
            ? running
              ? "Read it before you send it. The agent starts to work on it at once."
              : "This session has ended. Copy the prompt to use it in another one."
            : "This tab keeps your review when you switch sessions. Reloading or signing out clears it."}
        </DialogDescription>
      </div>
      {preview ? (
        <textarea
          ref={promptField}
          aria-label="Feedback prompt"
          readOnly
          value={prompt}
          className="h-[45dvh] min-h-0 max-h-full min-w-0 resize-none rounded-md border bg-muted/30 p-3 font-mono text-sm"
        />
      ) : (
        <div className="min-h-0 divide-y overflow-auto">
          {hasDraft && (
            <div className="flex flex-wrap items-center gap-2 py-3 text-sm">
              <span className="min-w-0 flex-1">
                Finish or discard your draft to preview feedback.
              </span>
              <Button size="sm" variant="outline" onClick={onResume}>
                Resume draft
              </Button>
            </div>
          )}
          {!hasDraft && notes.length === 0 && (
            <p className="py-4 text-sm">
              Open a changed file and choose Add note to start your review.
            </p>
          )}
          {notes.map((note) => {
            const outdated = valid && !isCurrent(note);
            const canUpdate =
              outdated &&
              current &&
              current.file.key === note.file.key &&
              current.diff.version === versions.get(note.file.key);
            return (
              <article key={note.id} className="py-3 text-sm">
                <p className="break-all font-mono font-medium">
                  <bdi>{note.file.path}</bdi>
                </p>
                <p className="mt-1 break-all text-xs text-muted-foreground">
                  {anchorLabel(note.anchor)} · {comparisonLabel(note.file)}
                </p>
                <p className="my-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{note.text}</p>
                {outdated && (
                  <p className="mb-2 text-sm font-medium">
                    Outdated. This change moved or disappeared. The prompt skips this note.
                  </p>
                )}
                {note.sent && (
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 font-medium">
                      {note.sent === "sent"
                        ? "Sent. The next prompt skips this note."
                        : "This note may have arrived. Check the terminal."}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={sending}
                      onClick={() => onSend([note.id], note.sent === "sent" ? undefined : "sent")}
                    >
                      {note.sent === "sent" ? "Include again" : "It arrived"}
                    </Button>
                  </div>
                )}
                {remove === note.id ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span>Remove this note?</span>
                    <Button size="sm" variant="outline" onClick={() => setRemove(undefined)}>
                      Keep
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={() => {
                        setRemove(undefined);
                        onRemove(note.id);
                      }}
                    >
                      Remove note
                    </Button>
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      className="gap-1.5"
                      disabled={hasDraft}
                      onClick={() => onEdit(note)}
                    >
                      <Pencil className="size-3.5" />
                      Edit
                    </Button>
                    {canUpdate && !hasDraft && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          onEdit({
                            ...note,
                            version: current.diff.version,
                            lines: current.diff.lines,
                          })
                        }
                      >
                        Attach to current file
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      className="gap-1.5"
                      disabled={hasDraft}
                      onClick={() => setRemove(note.id)}
                    >
                      <Trash2 className="size-3.5" />
                      Remove
                    </Button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
      <div className="space-y-3">
        <div aria-live="polite" className="text-sm">
          {busy && "Checking the latest changes…"}
          {state === "changed" && "The files changed. Check your notes and preview again."}
          {state === "copied" && "Prompt copied."}
          {state === "manual" && "Clipboard unavailable. Copy the selected prompt manually."}
          {state === "error" && (
            <p role="alert">
              Could not check the latest changes. Your notes are still here.{" "}
              <button className="underline" type="button" onClick={() => setReload((n) => n + 1)}>
                Try again
              </button>
            </p>
          )}
          {preview && unconfirmed && !sending && (
            <p role="alert">
              These notes may have arrived. Check the terminal before you send them again.
            </p>
          )}
          {valid && ready.length !== notes.length && (
            <p>
              {notes.length - upToDate.length} outdated · {upToDate.length - ready.length} sent ·{" "}
              {ready.length} included
            </p>
          )}
        </div>
        {clearing ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <p role="alert" className="w-full text-sm">
              Clear the notes, draft and reviewed marks for this session?
            </p>
            <Button variant="ghost" onClick={() => setClearing(false)}>
              Keep review
            </Button>
            <Button variant="destructive" onClick={onClear}>
              Discard review
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap justify-end gap-2">
            {!preview && (hasDraft || notes.length > 0 || reviewedCount > 0) && (
              <Button
                className="me-auto px-2 text-muted-foreground"
                variant="ghost"
                onClick={() => setClearing(true)}
              >
                Clear review
              </Button>
            )}
            <DialogClose asChild>
              <Button variant="ghost">Close</Button>
            </DialogClose>
            {preview ? (
              <>
                <Button
                  variant="outline"
                  disabled={busy || sending}
                  onClick={() => {
                    setPreview(false);
                    setState("ready");
                  }}
                >
                  Notes
                </Button>
                <Button
                  className="gap-1.5"
                  variant={running ? "outline" : "default"}
                  disabled={!(valid && prompt) || sending}
                  onClick={() => checkAndProceed("copy")}
                >
                  {state === "copied" ? (
                    <Check className="size-4" />
                  ) : (
                    <ClipboardCopy className="size-4" />
                  )}
                  Copy prompt
                </Button>
                {running && (
                  <Button
                    className="gap-1.5"
                    disabled={!(valid && prompt) || sending}
                    onClick={() => checkAndProceed("send")}
                  >
                    <Send className="size-4" />
                    {sending ? "Sending…" : "Send to this session"}
                  </Button>
                )}
              </>
            ) : (
              <Button disabled={!canPreview} onClick={() => checkAndProceed("preview")}>
                Preview prompt
              </Button>
            )}
          </div>
        )}
      </div>
    </DialogContent>
  );
}
