import { AtSign, Loader2, Mic, MicOff, Paperclip, X } from "lucide-react";
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner";
import {
  discardInput,
  getInputDraft,
  rememberInput,
  removeImage,
  sendInput,
  setInputError,
  setInputText,
  stageImages,
  watchInputDraft,
} from "@/lib/terminalInputDrafts";
import {
  extractImageFilesFromDataTransfer,
  IMAGE_ATTACHMENT_ACCEPT,
  MAX_IMAGE_ATTACHMENTS_PER_BATCH,
} from "./attachmentUtils";
import { ProjectPathPicker } from "./ProjectPathPicker";
import { insertPath, type PathTarget, pathTarget } from "./pathInsertion";
import { useVoiceInput } from "./useVoiceInput";

const MAX_ROWS = 5;
const ENTER_SENDS = "codepiper:send-on-enter";

function enterSendsByDefault() {
  try {
    const choice = localStorage.getItem(ENTER_SENDS);
    if (choice !== null) return choice === "true";
  } catch {
    // The preference still works for this terminal when storage is blocked.
  }
  return window.matchMedia("(pointer: fine)").matches;
}

function ImagePreview({ file, remove }: { file: File; remove: () => void }) {
  const [preview, setPreview] = useState("");
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return (
    <div className="relative shrink-0">
      {preview && (
        <img src={preview} alt={file.name} className="size-16 rounded border object-cover" />
      )}
      <button
        type="button"
        aria-label={`Remove ${file.name}`}
        onClick={remove}
        className="absolute end-0 top-0 flex size-11 items-start justify-end p-1"
      >
        <X className="size-6 rounded-full bg-background p-1 text-foreground shadow" />
      </button>
    </div>
  );
}

interface InputBarProps {
  sessionId: string;
  cwd: string;
  /** Preserve the draft and any recording while browsing terminal history. */
  hidden: boolean;
  onFocusChange: (focused: boolean) => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}

export function InputBar({ sessionId, cwd, hidden, inputRef, onFocusChange }: InputBarProps) {
  const subscribe = useCallback(
    (listener: () => void) => watchInputDraft(sessionId, listener),
    [sessionId]
  );
  const { text, images, outgoing, delivery, error, history } = useSyncExternalStore(subscribe, () =>
    getInputDraft(sessionId)
  );
  const sending = delivery === "sending";
  // The next message was begun before this one failed.
  const failed = sending ? null : outgoing;
  const voice = useVoiceInput(sessionId);
  const [enterSends, setEnterSends] = useState(enterSendsByDefault);
  const [composing, setComposing] = useState(false);
  const [target, setTarget] = useState<PathTarget>();
  const [undo, setUndo] = useState<{ text: string; start: number; end: number; after: string }>();
  const selection = useRef<[number, number] | null>(null);
  const barRef = useRef<HTMLElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const historyIndexRef = useRef(-1);
  const draftRef = useRef("");

  // biome-ignore lint/correctness/useExhaustiveDependencies: the text or placeholder decides the height, and a hidden field has none
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || 20;
    el.style.height = `${Math.min(el.scrollHeight, lineHeight * MAX_ROWS)}px`;
  }, [text, sending, hidden, inputRef]);

  const canSend =
    (text.trim().length > 0 || images.length > 0) &&
    !outgoing &&
    voice.state === "idle" &&
    !composing;

  /** Before a button goes away, or the next keys would go to the live terminal. */
  function keepFocus() {
    if (barRef.current?.contains(document.activeElement)) inputRef.current?.focus();
  }

  function editDraft(value: string) {
    if (value === text) return;
    setInputText(sessionId, value);
    setUndo(undefined);
    historyIndexRef.current = -1;
  }

  function openPaths(input: HTMLTextAreaElement, shortcut = false) {
    const next = pathTarget(input.value, input.selectionStart, input.selectionEnd);
    if (shortcut && next.query === undefined) return false;
    setTarget(next);
    onFocusChange(true);
    return true;
  }

  function closePaths(path?: string) {
    if (!target) return;
    setTarget(undefined);
    if (getInputDraft(sessionId).text !== target.text) {
      if (path) toast.info("Your draft changed. Choose the path again.");
      return;
    }
    if (!path) {
      selection.current = [target.start, target.end];
      return;
    }
    const result = insertPath(target, path);
    editDraft(result.text);
    selection.current = [result.caret, result.caret];
    if (target.text !== result.text) setUndo({ ...target, after: result.text });
  }

  function restoreFocus() {
    const input = inputRef.current;
    if (!(input && barRef.current?.contains(input))) return;
    input.focus();
    if (selection.current) input.setSelectionRange(...selection.current);
    selection.current = null;
  }

  function undoEdit() {
    if (!undo || undo.after !== getInputDraft(sessionId).text) return;
    editDraft(undo.text);
    selection.current = [undo.start, undo.end];
    requestAnimationFrame(restoreFocus);
  }

  function handleSend() {
    if (
      delivery === "check" &&
      !window.confirm("Check the terminal first. Send another copy of this message?")
    )
      return;
    historyIndexRef.current = -1;
    setUndo(undefined);
    inputRef.current?.focus();
    void sendInput(sessionId);
  }

  function recall(direction: "older" | "newer") {
    setUndo(undefined);
    let index = historyIndexRef.current;
    if (index < 0) {
      draftRef.current = text;
      // An edit or another page would lose the draft. It is now the newest entry, so pass it.
      rememberInput(sessionId, text);
      if (text) index = 0;
    }
    const { history } = getInputDraft(sessionId);
    index += direction === "older" ? 1 : -1;
    historyIndexRef.current = Math.max(-1, Math.min(index, history.length - 1));
    setInputText(
      sessionId,
      historyIndexRef.current < 0
        ? draftRef.current
        : history[history.length - 1 - historyIndexRef.current]
    );
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (composing || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (
      event.key === "z" &&
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      !event.altKey &&
      undo?.after === text
    ) {
      event.preventDefault();
      undoEdit();
      return;
    }
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      (enterSends || event.ctrlKey || event.metaKey)
    ) {
      event.preventDefault();
      if (!event.repeat && delivery === "idle" && canSend) handleSend();
      return;
    }
    if (event.key === "Escape" && text) {
      event.preventDefault();
      const { selectionStart: start, selectionEnd: end } = event.currentTarget;
      rememberInput(sessionId, text);
      editDraft("");
      setUndo({ text, start, end, after: "" });
      return;
    }
    const { selectionStart, selectionEnd } = event.currentTarget;
    if (
      selectionStart !== selectionEnd ||
      event.shiftKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    )
      return;
    if (event.key === "Tab" && openPaths(event.currentTarget, true)) {
      event.preventDefault();
      return;
    }
    const recalled = historyIndexRef.current >= 0;
    // In a draft, the arrow goes up a line, and from the first line to the start.
    if (
      event.key === "ArrowUp" &&
      history.length &&
      (recalled ? !text.slice(0, selectionStart).includes("\n") : selectionStart === 0)
    ) {
      event.preventDefault();
      recall("older");
    }
    if (event.key === "ArrowDown" && recalled && !text.slice(selectionStart).includes("\n")) {
      event.preventDefault();
      recall("newer");
    }
  }

  const composer = (
    <section
      ref={barRef}
      hidden={hidden}
      aria-label="Message composer"
      data-message-composer=""
      onFocus={() => onFocusChange(true)}
      onBlur={(event) => {
        // In another window the field keeps its focus. Hidden, it would give the next words to the terminal.
        const left = document.activeElement !== event.target;
        if (!target && left && !event.currentTarget.contains(event.relatedTarget))
          onFocusChange(false);
      }}
      className="min-w-0 shrink-0 border-t border-border bg-card px-2 py-1.5"
      style={{ paddingBottom: "max(0.375rem, env(safe-area-inset-bottom, 0px))" }}
      onMouseDown={(event) => {
        // A click on a button leaves the focus in the message.
        if (!(event.target as Element).closest("textarea, [role='alert'] span"))
          event.preventDefault();
      }}
      onPaste={(event) => {
        const files = extractImageFilesFromDataTransfer(event.clipboardData);
        if (!files.length) return;
        event.preventDefault();
        event.stopPropagation();
        stageImages(sessionId, files);
      }}
      onDragOver={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        stageImages(sessionId, Array.from(event.dataTransfer.files));
      }}
    >
      {failed && (
        <div
          role="alert"
          className="mb-1 flex flex-wrap items-center gap-x-3 rounded-md bg-destructive/10 px-2 text-sm text-destructive"
        >
          <span className="min-w-0 flex-1 basis-48 py-1 [overflow-wrap:anywhere]">
            {failed.error}
            <q className="line-clamp-2">
              {[failed.text, ...failed.images.map(({ file }) => file.name)].join(" ").trim()}
            </q>
          </span>
          <button type="button" onClick={handleSend} className="min-h-11 shrink-0 underline">
            {delivery === "check" ? "Send again" : "Retry"}
          </button>
          <button
            type="button"
            onClick={() => {
              keepFocus();
              discardInput(sessionId);
            }}
            className="min-h-11 shrink-0 underline"
          >
            Discard
          </button>
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="mb-1 flex items-center gap-2 rounded-md bg-destructive/10 px-2 text-sm text-destructive"
        >
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{error}</span>
          {delivery === "check" && !failed ? (
            <button
              type="button"
              onClick={() => {
                keepFocus();
                historyIndexRef.current = -1;
                discardInput(sessionId);
              }}
              className="min-h-11 shrink-0 underline"
            >
              Clear draft
            </button>
          ) : (
            <button
              type="button"
              aria-label="Dismiss error"
              onClick={() => {
                keepFocus();
                setInputError(sessionId, null);
              }}
              className="grid size-11 shrink-0 place-items-center"
            >
              <X className="size-4" />
            </button>
          )}
        </div>
      )}
      {images.length > 0 && (
        <fieldset aria-label="Attached images" className="mb-1 min-w-0 flex gap-2 overflow-x-auto">
          {images.map(({ file, id }) => (
            <ImagePreview
              key={id}
              file={file}
              remove={() => {
                keepFocus();
                removeImage(sessionId, id);
              }}
            />
          ))}
        </fieldset>
      )}
      <div className="rounded-lg border border-border bg-muted/30 px-2 pt-2 focus-within:border-primary">
        <textarea
          ref={inputRef}
          rows={1}
          aria-label="Message"
          enterKeyHint={enterSends ? "send" : "enter"}
          placeholder={
            sending
              ? `Sending: ${outgoing?.text || "images"}`
              : images.length
                ? "Add a message (optional)"
                : "Message"
          }
          value={text}
          onChange={(event) => editDraft(event.currentTarget.value)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={(event) => {
            // Firefox can commit the text here and deliver the final input event after React renders.
            editDraft(event.currentTarget.value);
            setComposing(false);
          }}
          onKeyDown={handleKeyDown}
          className="block w-full resize-none overflow-y-auto bg-transparent font-mono text-base leading-5 outline-none"
        />
        {undo?.after === text && (
          <button
            type="button"
            className="min-h-[44px] text-sm text-primary underline"
            onClick={undoEdit}
          >
            {text ? "Undo insert" : "Undo clear"}
          </button>
        )}
        <div className="flex flex-wrap items-center gap-1">
          <input
            ref={fileInputRef}
            type="file"
            accept={IMAGE_ATTACHMENT_ACCEPT}
            multiple
            className="hidden"
            onChange={(event) => {
              stageImages(sessionId, Array.from(event.currentTarget.files ?? []));
              event.currentTarget.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => {
              if (inputRef.current) openPaths(inputRef.current);
            }}
            aria-label="Insert path"
            aria-haspopup="dialog"
            title="Insert path (@name then Tab)"
            disabled={composing}
            className="flex size-[44px] items-center justify-center gap-1.5 rounded text-xs text-muted-foreground hover:bg-accent disabled:opacity-50 sm:w-auto sm:px-2"
          >
            <AtSign size={20} aria-hidden />
            <span className="hidden sm:inline">Insert path</span>
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            aria-label="Attach images"
            disabled={images.length >= MAX_IMAGE_ATTACHMENTS_PER_BATCH}
            className="grid size-[44px] place-items-center rounded text-muted-foreground hover:bg-accent disabled:opacity-50"
          >
            <Paperclip className="size-5" />
          </button>
          {voice.available && (
            <button
              type="button"
              onClick={() => void voice.toggle()}
              disabled={voice.state === "processing" || (delivery === "check" && !failed)}
              aria-label={
                voice.state === "processing"
                  ? "Transcribing"
                  : voice.state === "listening"
                    ? "Stop voice input"
                    : "Start voice input"
              }
              aria-pressed={voice.state === "listening"}
              className="grid size-[44px] place-items-center rounded text-muted-foreground hover:bg-accent aria-pressed:text-primary disabled:opacity-50"
            >
              {voice.state === "listening" ? (
                <MicOff className="size-5" />
              ) : voice.state === "processing" ? (
                <Loader2 className="size-5 animate-spin" />
              ) : (
                <Mic className="size-5" />
              )}
            </button>
          )}
          <label className="flex min-h-11 items-center gap-1.5 px-1 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={enterSends}
              onChange={(event) => {
                const checked = event.currentTarget.checked;
                setEnterSends(checked);
                try {
                  localStorage.setItem(ENTER_SENDS, String(checked));
                } catch {
                  // Private tabs can block preference storage.
                }
              }}
            />
            Enter sends
          </label>
          <button
            type="button"
            onClick={handleSend}
            disabled={!canSend}
            className="ms-auto flex min-h-11 items-center justify-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-50"
          >
            {sending ? (
              <>
                <Loader2 aria-hidden className="size-4 animate-spin" />
                Sending…
              </>
            ) : failed ? (
              "Send"
            ) : delivery === "check" ? (
              "Send again"
            ) : delivery === "retry" ? (
              "Retry"
            ) : (
              "Send"
            )}
          </button>
        </div>
      </div>
    </section>
  );

  return (
    <>
      {composer}
      {target && (
        <ProjectPathPicker
          sessionId={sessionId}
          cwd={cwd}
          initialQuery={target.query}
          onClose={closePaths}
          restoreFocus={restoreFocus}
        />
      )}
    </>
  );
}
