import { toast } from "sonner";
import {
  describeAttachmentUploadError,
  MAX_IMAGE_ATTACHMENTS_PER_BATCH,
  validateImageAttachment,
} from "@/components/terminal/attachmentUtils";
import { orderedInput } from "@/components/terminal/orderedInput";
import { ApiError, api, mayHaveArrived } from "./api";

const inputPrefix = "codepiper:input:";
const MAX_HISTORY = 50;

export interface DraftImage {
  id: number;
  file: File;
  path?: string;
}

export interface InputDraft {
  text: string;
  images: DraftImage[];
  /** After a failed send: "retry" when nothing arrived, "check" when the message may be there. */
  delivery: "idle" | "sending" | "retry" | "check";
  error: string | null;
  /** Sent and cleared messages, oldest first. */
  history: string[];
}

// Kept outside the page, so that a send ends and images stay when the composer closes.
const drafts = new Map<string, InputDraft>();
const listeners = new Map<string, () => void>();
let nextImage = 0;
let draftGeneration = 0;

function read(key: string) {
  try {
    return sessionStorage.getItem(inputPrefix + key);
  } catch {
    // Storage can be unavailable in private tabs.
    return null;
  }
}

function write(key: string, value: string) {
  try {
    if (value) sessionStorage.setItem(inputPrefix + key, value);
    else sessionStorage.removeItem(inputPrefix + key);
  } catch {
    // Storage can be full or unavailable. The draft still lives in this page.
  }
}

function readHistory(sessionId: string): string[] {
  const raw = read(`${sessionId}:history`);
  if (!raw) return [];
  try {
    const items: unknown = JSON.parse(raw);
    if (Array.isArray(items) && items.every((item) => typeof item === "string")) {
      return items.slice(-MAX_HISTORY);
    }
  } catch {
    // Broken history must not hide the current draft or its delivery status.
  }
  return [];
}

export function getInputDraft(sessionId: string): InputDraft {
  let draft = drafts.get(sessionId);
  if (!draft) {
    const check = read(`${sessionId}:check`) !== null;
    draft = {
      text: read(sessionId) ?? "",
      images: [],
      delivery: check ? "check" : "idle",
      error: check ? "Check the terminal before resending. Reattach any missing images." : null,
      history: readHistory(sessionId),
    };
    drafts.set(sessionId, draft);
  }
  return draft;
}

function update(sessionId: string, change: Partial<InputDraft>) {
  drafts.set(sessionId, { ...getInputDraft(sessionId), ...change });
  listeners.get(sessionId)?.();
}

export function watchInputDraft(sessionId: string, listener: () => void) {
  listeners.set(sessionId, listener);
  return () => {
    if (listeners.get(sessionId) === listener) listeners.delete(sessionId);
  };
}

export function hasInputDraft(sessionId: string) {
  const { text, images, delivery } = getInputDraft(sessionId);
  return Boolean(text || images.length || delivery !== "idle");
}

/** A refused message can go out with Enter again once it is another message. */
function afterEdit({ delivery, error }: InputDraft): Pick<InputDraft, "delivery" | "error"> {
  return delivery === "check" ? { delivery, error } : { delivery: "idle", error: null };
}

export function setInputText(sessionId: string, text: string) {
  const draft = getInputDraft(sessionId);
  if (draft.delivery === "sending" || text === draft.text) return;
  write(sessionId, text);
  update(sessionId, { ...afterEdit(draft), text });
}

export function appendInputText(sessionId: string, addition: string) {
  const { text } = getInputDraft(sessionId);
  setInputText(sessionId, [text.trim() && text, addition.trim()].filter(Boolean).join(" "));
}

export function setInputError(sessionId: string, error: string | null) {
  if (getInputDraft(sessionId).delivery !== "check") update(sessionId, { error });
}

export function rememberInput(sessionId: string, text: string) {
  const { history } = getInputDraft(sessionId);
  if (!text || history[history.length - 1] === text) return;
  const next = [...history, text].slice(-MAX_HISTORY);
  write(`${sessionId}:history`, JSON.stringify(next));
  update(sessionId, { history: next });
}

export function stageImages(sessionId: string, files: File[]) {
  const draft = getInputDraft(sessionId);
  if (draft.delivery === "sending" || !files.length) return;
  const images = [...draft.images];
  let issue: string | null = null;
  for (const file of files) {
    if (images.length === MAX_IMAGE_ATTACHMENTS_PER_BATCH) {
      issue = `Attach up to ${MAX_IMAGE_ATTACHMENTS_PER_BATCH} images. Remove one to add another.`;
      break;
    }
    const invalid = validateImageAttachment(file);
    if (invalid) issue = invalid;
    else images.push({ id: ++nextImage, file });
  }
  if (images.length > draft.images.length) update(sessionId, { ...afterEdit(draft), images });
  setInputError(sessionId, issue);
}

export function removeImage(sessionId: string, id: number) {
  const draft = getInputDraft(sessionId);
  if (draft.delivery === "sending") return;
  update(sessionId, { ...afterEdit(draft), images: draft.images.filter((item) => item.id !== id) });
}

export function discardInput(sessionId: string) {
  rememberInput(sessionId, getInputDraft(sessionId).text);
  write(sessionId, "");
  write(`${sessionId}:check`, "");
  update(sessionId, { text: "", images: [], delivery: "idle", error: null });
}

export function isUploading(sessionId: string) {
  const { delivery, images } = getInputDraft(sessionId);
  return delivery === "sending" && images.some(({ path }) => !path);
}

/** Sends the draft once, also when the composer closes before the end. */
export async function sendInput(
  sessionId: string,
  client: Pick<typeof api, "uploadImage" | "sendText"> = api
) {
  const { text, images, delivery } = getInputDraft(sessionId);
  if (delivery === "sending") return;
  // The same terminal can reopen before an upload or a send returns.
  const generation = draftGeneration;
  const signedOut = () => generation !== draftGeneration;
  const fail = (next: "retry" | "check", error: string) => {
    if (signedOut()) return;
    if (next === "retry") write(`${sessionId}:check`, "");
    update(sessionId, { delivery: next, error });
    if (!listeners.has(sessionId))
      toast.error("Check your message", { description: error, duration: 15_000 });
  };

  update(sessionId, { delivery: "sending", error: null });
  const notSent = delivery === "check" ? "check" : "retry";
  const reached = await orderedInput.enqueue(sessionId, "", async () => {
    try {
      for (const image of images) {
        image.path ??= (await client.uploadImage(sessionId, image.file)).path;
        if (signedOut()) return;
      }
    } catch (error) {
      fail(notSent, `${describeAttachmentUploadError(error)} No message was sent.`);
      return false;
    }

    write(`${sessionId}:check`, "1");
    try {
      await client.sendText(sessionId, {
        text: [text.trim() && text, images.map(({ path }) => path).join("\n")]
          .filter(Boolean)
          .join("\n\n"),
        newline: true,
      });
      if (!signedOut()) discardInput(sessionId);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not confirm delivery.";
      const refused = error instanceof ApiError && error.status > 0 && error.status < 500;
      fail(
        mayHaveArrived(error) ? "check" : "retry",
        refused
          ? message
          : `${message} The message may have arrived. Check the terminal before retrying.`
      );
      return false;
    }
  });
  if (!reached) fail(notSent, "Earlier input did not reach the terminal. No message was sent.");
}

export function clearInputDrafts() {
  draftGeneration++;
  drafts.clear();
  orderedInput.clear();
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(inputPrefix)) sessionStorage.removeItem(key);
    }
  } catch {
    // Storage can be unavailable in private tabs.
  }
}
