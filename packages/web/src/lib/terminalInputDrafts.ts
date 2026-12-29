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

interface Message {
  text: string;
  images: DraftImage[];
  error: string | null;
}

export interface InputDraft extends Message {
  /** On its way, so that the field is free. If it fails, it returns to an empty field or waits here. */
  outgoing: Message | null;
  /** After a failed send: "retry" when nothing arrived, "check" when the message may be there. */
  delivery: "idle" | "sending" | "retry" | "check";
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
    const left = read(`${sessionId}:outgoing`);
    const error = check
      ? "Check the terminal before resending. Reattach any missing images."
      : left
        ? "This message was not sent. Reattach any missing images."
        : read(`${sessionId}:images`) && "The page was reloaded. Reattach any missing images.";
    draft = {
      text: read(sessionId) ?? "",
      images: [],
      error: left ? null : error,
      outgoing: left ? { text: left, images: [], error } : null,
      delivery: check ? "check" : left ? "retry" : "idle",
      history: readHistory(sessionId),
    };
    drafts.set(sessionId, draft);
  }
  return draft;
}

const hasContent = ({ text, images }: Message) => Boolean(text || images.length);

function update(sessionId: string, change: Partial<InputDraft>) {
  const draft = { ...getInputDraft(sessionId), ...change };
  drafts.set(sessionId, draft);
  // After a reload, a message on its way returns to an empty field.
  const next = hasContent(draft);
  write(sessionId, (next ? draft : (draft.outgoing ?? draft)).text);
  write(`${sessionId}:outgoing`, (next && draft.outgoing?.text) || "");
  write(`${sessionId}:images`, draft.images.length || draft.outgoing?.images.length ? "1" : "");
  listeners.get(sessionId)?.();
}

export function watchInputDraft(sessionId: string, listener: () => void) {
  listeners.set(sessionId, listener);
  return () => {
    if (listeners.get(sessionId) === listener) listeners.delete(sessionId);
  };
}

export function hasInputDraft(sessionId: string) {
  const draft = getInputDraft(sessionId);
  return hasContent(draft) || draft.delivery !== "idle" || draft.error !== null;
}

/** A refused message can go out with Enter again once it is another message. */
function afterEdit({ delivery, outgoing }: InputDraft) {
  if (outgoing) return { error: null };
  return delivery === "check" ? {} : { delivery: "idle" as const, error: null };
}

export function setInputText(sessionId: string, text: string) {
  const draft = getInputDraft(sessionId);
  if (text === draft.text) return;
  update(sessionId, { ...afterEdit(draft), text });
}

export function appendInputText(sessionId: string, addition: string) {
  const { text } = getInputDraft(sessionId);
  setInputText(sessionId, [text.trim() && text, addition.trim()].filter(Boolean).join(" "));
}

export function setInputError(sessionId: string, error: string | null) {
  const { outgoing, delivery } = getInputDraft(sessionId);
  // Only a new problem may replace the warning about a message that may have arrived.
  if (error || outgoing || delivery !== "check") update(sessionId, { error });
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
  if (!files.length) return;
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
  update(sessionId, { ...afterEdit(draft), images: draft.images.filter((item) => item.id !== id) });
}

const EMPTY = { text: "", images: [], error: null };

/** Ends a message that arrived or was given up. The next one, if it was begun, stays in the field. */
export function discardInput(sessionId: string) {
  const { text, outgoing } = getInputDraft(sessionId);
  rememberInput(sessionId, outgoing?.text ?? text);
  write(`${sessionId}:check`, "");
  update(sessionId, { ...(!outgoing && EMPTY), outgoing: null, delivery: "idle" });
}

export function isUploading(sessionId: string) {
  const { delivery, outgoing } = getInputDraft(sessionId);
  return delivery === "sending" && !!outgoing?.images.some(({ path }) => !path);
}

/** Sends the message that failed aside, or else the draft. The composer can close before the end. */
export async function sendInput(
  sessionId: string,
  client: Pick<typeof api, "uploadImage" | "sendText"> = api
) {
  const draft = getInputDraft(sessionId);
  const { delivery, outgoing } = draft;
  if (delivery === "sending") return;
  const { text, images } = outgoing ?? draft;
  // The same terminal can reopen before an upload or a send returns.
  const generation = draftGeneration;
  const signedOut = () => generation !== draftGeneration;
  const fail = (next: "retry" | "check", error: string) => {
    if (signedOut()) return;
    if (next === "retry") write(`${sessionId}:check`, "");
    const message = { text, images, error };
    const nextBegun = hasContent(getInputDraft(sessionId));
    update(sessionId, {
      ...(nextBegun ? { outgoing: message } : { ...message, outgoing: null }),
      delivery: next,
    });
    if (!listeners.has(sessionId))
      toast.error("Check your message", { description: error, duration: 15_000 });
  };

  update(sessionId, {
    ...(!outgoing && EMPTY),
    outgoing: { text, images, error: null },
    delivery: "sending",
  });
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
