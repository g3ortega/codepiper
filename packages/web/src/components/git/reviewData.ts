import { api } from "@/lib/api";
import { comparisonFiles, lineCount, type ReviewFile, workingFiles } from "./review";

const IMAGE = /\.(png|jpe?g|gif|webp|ico|bmp|avif)$/i;

interface DiffMeta {
  version: string;
  lines: { old: number; new: number };
}

export type FileDiff = DiffMeta &
  (
    | { kind: "text"; old: string; new: string }
    | { kind: "image"; old: Blob | null; new: Blob | null }
    | { kind: "binary" }
  );

async function fingerprint(content: string | Blob | null) {
  if (content === null) return "-";
  const bytes =
    typeof content === "string"
      ? new TextEncoder().encode(content)
      : new Uint8Array(await content.arrayBuffer());
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest)).join(".");
  }
  // Local HTTP dashboards without Web Crypto still need a change detector.
  let checksum = 0;
  for (const byte of bytes) checksum = Math.imul(31, checksum) + byte;
  return `${bytes.length}.${checksum}`;
}

export async function readDiff(sessionId: string, file: ReviewFile): Promise<FileDiff> {
  const image = IMAGE.test(file.path) && (!file.origPath || IMAGE.test(file.origPath));
  const read = async (ref: string | undefined, path: string) => {
    if (!ref) return null;
    if (!(image || file.stat?.binary)) {
      try {
        return (await api.getGitFile(sessionId, ref, path)).content;
      } catch (error) {
        if (!(error && typeof error === "object" && "status" in error && error.status === 415))
          throw error;
      }
    }
    const blob = await api.getGitFileRawBlob(sessionId, ref, path);
    if (!blob) throw new Error("Could not read the image.");
    return blob;
  };

  const [before, after] = await Promise.all([
    read(file.originalRef, file.origPath ?? file.path),
    read(file.modifiedRef, file.path),
  ]);
  const version = (await Promise.all([fingerprint(before), fingerprint(after)])).join("/");
  const lines = { old: 0, new: 0 };
  if (before instanceof Blob || after instanceof Blob) {
    if (!image) return { kind: "binary", lines, version };
    return {
      kind: "image",
      old: before instanceof Blob ? before : null,
      new: after instanceof Blob ? after : null,
      lines,
      version,
    };
  }
  if (before?.includes("\0") || after?.includes("\0")) return { kind: "binary", lines, version };
  return {
    kind: "text",
    old: before ?? "",
    new: after ?? "",
    lines: { old: lineCount(before ?? ""), new: lineCount(after ?? "") },
    version,
  };
}

// Keys include both immutable commit ids. Only working files require another content read.
export async function checkVersions(
  sessionId: string,
  files: ReviewFile[],
  cancelled: () => boolean
) {
  const versions = new Map<string, string | null>();
  const working = files.filter((f) => f.context !== "commit" && f.context !== "branch");
  const bases = new Set(files.flatMap((f) => (f.base ? [f.base] : [])));
  for (const base of bases) {
    if (cancelled()) return versions;
    const comparison = await api.getGitDiffStat(sessionId, "HEAD", base);
    const current = new Set(comparisonFiles(comparison, "HEAD", base).map((f) => f.key));
    for (const file of files) {
      if (file.base === base && !current.has(file.key)) versions.set(file.key, null);
    }
  }
  if (!working.length || cancelled()) return versions;
  const current = new Set(workingFiles(await api.getGitStatus(sessionId)).map((f) => f.key));
  const queue = new Map(working.map((file) => [file.key, file])).values();
  async function checkFiles() {
    for (const file of queue) {
      if (cancelled()) return;
      if (!current.has(file.key)) {
        versions.set(file.key, null);
        continue;
      }
      versions.set(file.key, (await readDiff(sessionId, file)).version);
    }
  }
  await Promise.all([checkFiles(), checkFiles()]);
  return versions;
}
