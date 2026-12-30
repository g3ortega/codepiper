export const IMAGE_ATTACHMENT_ACCEPT = "image/png,image/jpeg,image/gif,image/webp";
export const MAX_IMAGE_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGE_ATTACHMENTS_PER_BATCH = 5;

const SUPPORTED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export function validateImageAttachment(file: File): string | null {
  if (!SUPPORTED_IMAGE_TYPES.has(file.type)) {
    return "Invalid image type. Allowed: PNG, JPEG, GIF, WebP";
  }

  if (file.size > MAX_IMAGE_ATTACHMENT_BYTES) {
    return `Image too large (${(file.size / 1024 / 1024).toFixed(1)}MB, max 10MB)`;
  }

  return null;
}

export function hasFilePayload(transfer: DataTransfer | null): boolean {
  if (!transfer) {
    return false;
  }
  if (Array.from(transfer.items ?? []).some((item) => item.kind === "file")) {
    return true;
  }
  return Array.from(transfer.types ?? []).includes("Files");
}

/** The images to attach from a paste, or none if it has text of its own. */
export function extractImageFilesFromDataTransfer(transfer: DataTransfer | null): File[] {
  if (!transfer) {
    return [];
  }

  const files = Array.from(transfer.files ?? []).filter((file) => file.type.startsWith("image/"));
  // A clipboard can expose the same images twice, once through each list.
  const unmatched = [...files];
  for (const item of Array.from(transfer.items ?? [])) {
    if (!item.type.startsWith("image/")) continue;
    const file = item.getAsFile();
    if (!file) continue;
    const i = unmatched.findIndex(
      (other) =>
        file.name === other.name &&
        file.type === other.type &&
        file.size === other.size &&
        file.lastModified === other.lastModified
    );
    if (i === -1) files.push(file);
    else unmatched.splice(i, 1);
  }
  // A spreadsheet adds a picture of the cells to their text. A file manager adds the names of the files.
  const names = new Set(files.map((file) => file.name));
  const lines = transfer.getData("text/plain").split(/[\r\n]+/);
  const named = lines.every((line) => !line.trim() || names.has(line.trim().replace(/^.*\//, "")));
  return named ? files : [];
}

function extractErrorStatus(error: unknown): number | null {
  if (typeof error !== "object" || error === null || !("status" in error)) {
    return null;
  }
  const candidate = (error as { status?: unknown }).status;
  return typeof candidate === "number" && Number.isFinite(candidate) ? candidate : null;
}

function extractErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message.trim();
  }
  if (typeof error === "string") {
    return error.trim();
  }
  return "";
}

export function describeAttachmentUploadError(error: unknown): string {
  const status = extractErrorStatus(error);
  const message = extractErrorMessage(error).slice(0, 140);
  const lower = message.toLowerCase();

  if (
    status === 413 ||
    lower.includes("too large") ||
    lower.includes("payload too large") ||
    lower.includes("max 10mb")
  ) {
    return "Image rejected: file is too large (max 10MB).";
  }

  if (
    status === 415 ||
    lower.includes("invalid image type") ||
    lower.includes("unsupported image")
  ) {
    return "Image rejected: unsupported format (PNG, JPEG, GIF, WebP only).";
  }

  if (status === 401 || status === 403) {
    return "Upload blocked by daemon auth. Refresh and try again.";
  }

  if (status !== null && status >= 500) {
    return `Daemon upload failed (HTTP ${status}).`;
  }

  if (status !== null && status > 0) {
    return message || `Upload failed (HTTP ${status}).`;
  }

  return message || "Unknown upload error.";
}
