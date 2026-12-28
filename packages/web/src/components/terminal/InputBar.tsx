import { Loader2, Mic, MicOff, Paperclip, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { inputDraftKey } from "@/lib/terminalInputDrafts";
import {
  describeAttachmentUploadError,
  extractImageFilesFromDataTransfer,
  IMAGE_ATTACHMENT_ACCEPT,
  MAX_IMAGE_ATTACHMENTS_PER_BATCH,
  validateImageAttachment,
} from "./attachmentUtils";

const MAX_ROWS = 5;
const MAX_HISTORY = 50;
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

interface DraftImage {
  id: number;
  file: File;
  path?: string;
}

function ImagePreview({
  file,
  disabled,
  remove,
}: {
  file: File;
  disabled: boolean;
  remove: () => void;
}) {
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
        disabled={disabled}
        className="absolute end-0 top-0 flex size-11 items-start justify-end p-1 disabled:opacity-50"
      >
        <X className="size-6 rounded-full bg-background p-1 text-foreground shadow" />
      </button>
    </div>
  );
}

interface InputBarProps {
  sessionId: string;
  isEnded: boolean;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: { transcript: string };
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
}

interface SpeechRecognitionConstructorLike {
  new (): SpeechRecognitionLike;
}

function getSpeechRecognitionConstructor(): SpeechRecognitionConstructorLike | null {
  if (typeof window === "undefined") {
    return null;
  }

  const speech = window as Window & {
    SpeechRecognition?: SpeechRecognitionConstructorLike;
    webkitSpeechRecognition?: SpeechRecognitionConstructorLike;
  };
  return speech.SpeechRecognition ?? speech.webkitSpeechRecognition ?? null;
}

function supportsMediaRecorderTranscription(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  return typeof MediaRecorder !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
}

function getPreferredRecordingMimeType(): string | undefined {
  if (typeof window === "undefined" || typeof MediaRecorder === "undefined") {
    return undefined;
  }

  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
    "audio/ogg",
    "audio/mp4",
  ];

  for (const candidate of candidates) {
    if (MediaRecorder.isTypeSupported(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export function InputBar({ sessionId, isEnded }: InputBarProps) {
  const storageKey = inputDraftKey(sessionId);

  const [inputText, setInputText] = useState(() => {
    try {
      return sessionStorage.getItem(storageKey) ?? "";
    } catch {
      return "";
    }
  });
  const [sending, setSending] = useState(false);
  const checkKey = `${storageKey}:check`;
  const [delivery, setDelivery] = useState<"idle" | "retry" | "check">(() => {
    try {
      return sessionStorage.getItem(checkKey) ? "check" : "idle";
    } catch {
      return "idle";
    }
  });
  const [sendError, setSendError] = useState<string | null>(
    delivery === "check"
      ? "Check the terminal before resending. Reattach any missing images."
      : null
  );
  const [images, setImages] = useState<DraftImage[]>([]);
  const [enterSends, setEnterSends] = useState(enterSendsByDefault);
  const [composing, setComposing] = useState(false);
  const [cleared, setCleared] = useState(false);
  const nextId = useRef(0);
  const attempt = useRef<symbol | null>(null);
  const [voiceSupported, setVoiceSupported] = useState(false);
  const [voiceFallbackSupported, setVoiceFallbackSupported] = useState(false);
  const [voiceListening, setVoiceListening] = useState(false);
  const [voiceProcessing, setVoiceProcessing] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const voiceRecognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaChunksRef = useRef<Blob[]>([]);
  const microphoneRequest = useRef<symbol | null>(null);
  const historyRef = useRef<string[]>([]);
  const historyIndexRef = useRef(-1);
  const draftRef = useRef("");

  useEffect(() => {
    try {
      if (inputText) {
        sessionStorage.setItem(storageKey, inputText);
      } else {
        sessionStorage.removeItem(storageKey);
      }
    } catch {
      // sessionStorage may be full or disabled
    }
  }, [inputText, storageKey]);

  useEffect(() => {
    const el = textareaRef.current;
    if (el && el.value.length > 0) {
      el.selectionStart = el.value.length;
      el.selectionEnd = el.value.length;
    }
  }, []);

  const adjustHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || 20;
    const maxHeight = lineHeight * MAX_ROWS;
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: inputText drives re-measurement when text changes (e.g. history navigation)
  useLayoutEffect(() => {
    adjustHeight();
  }, [inputText, adjustHeight]);

  useLayoutEffect(
    () => () => {
      attempt.current = null;
    },
    []
  );

  function stageImages(files: File[]) {
    if (sending || isEnded || !files.length) return;
    const accepted: DraftImage[] = [];
    let error: string | null = null;
    for (const file of files) {
      if (images.length + accepted.length === MAX_IMAGE_ATTACHMENTS_PER_BATCH) {
        error = `Attach up to ${MAX_IMAGE_ATTACHMENTS_PER_BATCH} images. Remove one to add another.`;
        break;
      }
      const issue = validateImageAttachment(file);
      if (issue) error = issue;
      else accepted.push({ id: ++nextId.current, file });
    }
    if (accepted.length) setImages([...images, ...accepted]);
    if (delivery !== "check") setSendError(error);
  }

  useEffect(() => {
    setVoiceSupported(Boolean(getSpeechRecognitionConstructor()));
    setVoiceFallbackSupported(supportsMediaRecorderTranscription());
  }, []);

  const appendTranscriptToInput = useCallback((transcript: string) => {
    const trimmed = transcript.trim();
    if (!trimmed) {
      return;
    }
    setInputText((prev) => {
      const prefix = prev.trim().length > 0 ? `${prev} ` : prev;
      return `${prefix}${trimmed}`;
    });
  }, []);

  const releaseVoiceMediaResources = useCallback(() => {
    mediaChunksRef.current = [];
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // best-effort cleanup
        }
      }
      mediaStreamRef.current = null;
    }
    mediaRecorderRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      microphoneRequest.current = null;
      if (mediaRecorderRef.current) {
        mediaRecorderRef.current.onstop = null;
        mediaRecorderRef.current.ondataavailable = null;
      }
      if (voiceRecognitionRef.current) {
        try {
          voiceRecognitionRef.current.stop();
        } catch {
          // ignore cleanup errors
        }
      }
      releaseVoiceMediaResources();
    };
  }, [releaseVoiceMediaResources]);

  const handleToggleVoice = useCallback(() => {
    if (sending || isEnded || voiceProcessing || delivery === "check") return;

    if (voiceListening) {
      try {
        if (mediaRecorderRef.current?.state === "recording") {
          mediaRecorderRef.current.stop();
        } else {
          voiceRecognitionRef.current?.stop();
        }
      } catch {
        releaseVoiceMediaResources();
        setVoiceListening(false);
        setSendError("Could not finish recording.");
      }
      return;
    }

    const SpeechRecognitionCtor = getSpeechRecognitionConstructor();
    if (SpeechRecognitionCtor) {
      if (!voiceRecognitionRef.current) {
        const recognition = new SpeechRecognitionCtor();
        recognition.lang = navigator.language || "en-US";
        recognition.continuous = false;
        recognition.interimResults = true;
        recognition.maxAlternatives = 1;

        recognition.onresult = (event) => {
          const chunks: string[] = [];
          for (let i = event.resultIndex; i < event.results.length; i++) {
            const result = event.results[i];
            if (result?.isFinal) {
              const transcript = result[0]?.transcript?.trim();
              if (transcript) {
                chunks.push(transcript);
              }
            }
          }
          if (chunks.length > 0) {
            appendTranscriptToInput(chunks.join(" "));
          }
        };

        recognition.onerror = (event) => {
          const code = event.error ?? "unknown";
          setSendError(`Voice input failed (${code}).`);
          setVoiceListening(false);
        };
        recognition.onend = () => {
          setVoiceListening(false);
        };

        voiceRecognitionRef.current = recognition;
      }

      try {
        setSendError(null);
        voiceRecognitionRef.current.start();
        setVoiceListening(true);
      } catch (error) {
        setVoiceListening(false);
        setSendError(error instanceof Error ? error.message : "Unable to start voice input");
      }
      return;
    }

    if (!voiceFallbackSupported) {
      setVoiceSupported(false);
      setSendError("Voice input is not supported on this browser.");
      return;
    }

    const request = Symbol();
    microphoneRequest.current = request;
    setVoiceProcessing(true);
    void (async () => {
      try {
        setSendError(null);
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (microphoneRequest.current !== request) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        mediaStreamRef.current = stream;
        mediaChunksRef.current = [];

        const mimeType = getPreferredRecordingMimeType();
        const recorder = mimeType
          ? new MediaRecorder(stream, { mimeType })
          : new MediaRecorder(stream);

        recorder.ondataavailable = (event) => {
          if (event.data.size > 0) {
            mediaChunksRef.current.push(event.data);
          }
        };
        recorder.onerror = () => {
          recorder.onstop = null;
          releaseVoiceMediaResources();
          setSendError("Voice recording failed.");
          setVoiceListening(false);
        };
        recorder.onstop = () => {
          const chunks = [...mediaChunksRef.current];
          releaseVoiceMediaResources();
          setVoiceListening(false);
          if (chunks.length === 0) {
            return;
          }

          const blobType = recorder.mimeType || mimeType || "audio/webm";
          const audioBlob = new Blob(chunks, { type: blobType });
          const audioExtension = blobType.includes("ogg")
            ? "ogg"
            : blobType.includes("mp4")
              ? "m4a"
              : "webm";
          setVoiceProcessing(true);
          void api
            .transcribeAudio(sessionId, audioBlob, `voice-input.${audioExtension}`)
            .then(({ transcript }) => {
              appendTranscriptToInput(transcript);
            })
            .catch((error) => {
              setSendError(error instanceof Error ? error.message : "Voice transcription failed");
            })
            .finally(() => {
              setVoiceProcessing(false);
            });
        };

        mediaRecorderRef.current = recorder;
        recorder.start(250);
        setVoiceListening(true);
      } catch (error) {
        releaseVoiceMediaResources();
        setVoiceListening(false);
        setSendError(error instanceof Error ? error.message : "Unable to start voice recording");
      } finally {
        if (microphoneRequest.current === request) {
          microphoneRequest.current = null;
          setVoiceProcessing(false);
        }
      }
    })();
  }, [
    appendTranscriptToInput,
    delivery,
    isEnded,
    releaseVoiceMediaResources,
    sending,
    sessionId,
    voiceFallbackSupported,
    voiceListening,
    voiceProcessing,
  ]);

  const hasText = inputText.trim().length > 0;
  const canSend =
    (hasText || images.length > 0) &&
    !isEnded &&
    !sending &&
    !voiceListening &&
    !voiceProcessing &&
    !composing;
  const voiceAvailable = voiceSupported || voiceFallbackSupported;

  function remember(text: string) {
    const history = historyRef.current;
    if (text && history[history.length - 1] !== text) {
      history.push(text);
      if (history.length > MAX_HISTORY) history.shift();
    }
    historyIndexRef.current = -1;
    draftRef.current = "";
  }

  function markUnconfirmed(unconfirmed: boolean) {
    try {
      if (unconfirmed) sessionStorage.setItem(checkKey, "1");
      else sessionStorage.removeItem(checkKey);
    } catch {
      // The warning still applies until this tab reloads.
    }
  }

  function clearDraft() {
    markUnconfirmed(false);
    remember(inputText);
    setInputText("");
    setCleared(false);
    setImages([]);
    setDelivery("idle");
    setSendError(null);
  }

  async function handleSend() {
    if (!canSend || attempt.current) return;
    if (
      delivery === "check" &&
      !window.confirm("Check the terminal first. Send another copy of this message?")
    )
      return;

    const request = Symbol();
    attempt.current = request;
    setSending(true);
    setSendError(null);
    let submitting = false;
    try {
      const paths: string[] = [];
      for (const image of images) {
        let path = image.path;
        if (!path) {
          const uploaded = await api.uploadImage(sessionId, image.file);
          if (attempt.current !== request) return;
          if (typeof uploaded?.path !== "string" || !uploaded.path.trim())
            throw new Error("No file path was returned.");
          path = uploaded.path;
          setImages((current) =>
            current.map((item) => (item.id === image.id ? { ...item, path } : item))
          );
        }
        paths.push(path);
      }
      const text = [hasText ? inputText : "", paths.join("\n")].filter(Boolean).join("\n\n");
      submitting = true;
      markUnconfirmed(true);
      await api.sendText(sessionId, { text, newline: true });
      if (attempt.current !== request) return;
      clearDraft();
      textareaRef.current?.focus();
    } catch (error) {
      if (attempt.current !== request) return;
      if (!submitting) {
        setSendError(`${describeAttachmentUploadError(error)} No message was sent.`);
        setDelivery("retry");
        return;
      }
      const response = error instanceof ApiError ? error.response : null;
      const pasted =
        response &&
        typeof response === "object" &&
        "textDelivered" in response &&
        response.textDelivered === true;
      const uncertain = !(error instanceof ApiError) || error.status === 0 || error.status >= 500;
      const message = error instanceof Error ? error.message : "Could not confirm delivery.";
      setSendError(
        uncertain && !pasted
          ? `${message} The message may have arrived. Check the terminal before retrying.`
          : message
      );
      if (!(pasted || uncertain)) markUnconfirmed(false);
      setDelivery(pasted || uncertain ? "check" : "retry");
    } finally {
      if (attempt.current === request) {
        attempt.current = null;
        setSending(false);
      }
    }
  }

  function recall(direction: "older" | "newer") {
    const history = historyRef.current;
    if (historyIndexRef.current < 0) draftRef.current = inputText;
    const index = historyIndexRef.current + (direction === "older" ? 1 : -1);
    historyIndexRef.current = Math.max(-1, Math.min(index, history.length - 1));
    setInputText(
      historyIndexRef.current < 0
        ? draftRef.current
        : history[history.length - 1 - historyIndexRef.current]
    );
    setCleared(false);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (composing || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || sending)
      return;
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      (enterSends || event.ctrlKey || event.metaKey)
    ) {
      event.preventDefault();
      if (!event.repeat && delivery === "idle") void handleSend();
      return;
    }
    if (event.key === "Escape" && inputText) {
      event.preventDefault();
      remember(inputText);
      setInputText("");
      setCleared(true);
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
    if (
      event.key === "ArrowUp" &&
      historyRef.current.length &&
      !inputText.slice(0, selectionStart).includes("\n")
    ) {
      event.preventDefault();
      recall("older");
    }
    if (
      event.key === "ArrowDown" &&
      historyIndexRef.current >= 0 &&
      !inputText.slice(selectionStart).includes("\n")
    ) {
      event.preventDefault();
      recall("newer");
    }
  }

  return (
    <section
      aria-label="Message composer"
      data-message-composer=""
      className="min-w-0 shrink-0 border-t border-border bg-card px-2 py-1.5"
      style={{ paddingBottom: "max(0.375rem, env(safe-area-inset-bottom, 0px))" }}
      onPaste={(event) => {
        const files = extractImageFilesFromDataTransfer(event.clipboardData);
        if (!files.length) return;
        event.preventDefault();
        event.stopPropagation();
        stageImages(files);
      }}
      onDragOver={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        stageImages(Array.from(event.dataTransfer.files));
      }}
    >
      {sendError && (
        <div
          role="alert"
          className="mb-1 flex items-center gap-2 rounded-md bg-destructive/10 px-2 text-sm text-destructive"
        >
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{sendError}</span>
          {delivery === "check" ? (
            <button type="button" onClick={clearDraft} className="min-h-11 shrink-0 underline">
              Clear draft
            </button>
          ) : (
            <button
              type="button"
              aria-label="Dismiss error"
              onClick={() => setSendError(null)}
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
              disabled={sending}
              remove={() => {
                setImages(images.filter((item) => item.id !== id));
                if (delivery !== "check") setSendError(null);
              }}
            />
          ))}
        </fieldset>
      )}
      <div className="rounded-lg border border-border bg-muted/30 px-2 pt-2 focus-within:border-primary">
        <textarea
          ref={textareaRef}
          rows={1}
          aria-label="Message"
          enterKeyHint={enterSends ? "send" : "enter"}
          placeholder={images.length ? "Add a message (optional)" : "Message"}
          value={inputText}
          onChange={(event) => {
            setInputText(event.target.value);
            setCleared(false);
            historyIndexRef.current = -1;
          }}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onKeyDown={handleKeyDown}
          readOnly={sending}
          className="block w-full resize-none overflow-y-auto bg-transparent font-mono text-base leading-5 outline-none"
        />
        {cleared && !inputText && (
          <button
            type="button"
            className="min-h-11 text-sm text-primary underline"
            onClick={() => {
              recall("older");
              textareaRef.current?.focus();
            }}
          >
            Undo clear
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
              stageImages(Array.from(event.currentTarget.files ?? []));
              event.currentTarget.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            aria-label="Attach images"
            disabled={sending || images.length >= MAX_IMAGE_ATTACHMENTS_PER_BATCH}
            className="grid size-11 place-items-center rounded text-muted-foreground hover:bg-accent disabled:opacity-50"
          >
            <Paperclip className="size-5" />
          </button>
          {voiceAvailable && (
            <button
              type="button"
              onClick={handleToggleVoice}
              disabled={sending || voiceProcessing || delivery === "check"}
              aria-label={
                voiceProcessing
                  ? "Transcribing"
                  : voiceListening
                    ? "Stop voice input"
                    : "Start voice input"
              }
              aria-pressed={voiceListening}
              className="grid size-11 place-items-center rounded text-muted-foreground hover:bg-accent aria-pressed:text-primary disabled:opacity-50"
            >
              {voiceListening ? (
                <MicOff className="size-5" />
              ) : voiceProcessing ? (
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
}
