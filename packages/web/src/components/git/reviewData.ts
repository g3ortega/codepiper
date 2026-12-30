import { ApiError, api } from "@/lib/api";
import { comparisonFiles, lineCount, type ReviewFile, versionOf, workingFiles } from "./review";

const IMAGE = /\.(png|jpe?g|gif|webp|ico|bmp|avif)$/i;

export type FileDiff = { version: string; lines: { old: number; new: number } } & (
  | { kind: "text"; old: string; new: string; link: boolean }
  | { kind: "image"; old?: Blob; new?: Blob }
  | { kind: "none"; message: string; patch: boolean }
);

// The refs of a commit or branch are in the key, so its content cannot change.
function isWorking(file: ReviewFile) {
  return file.context !== "commit" && file.context !== "branch";
}

function sides<T>(file: ReviewFile, read: (ref: string, path: string) => Promise<T>) {
  const { path, origPath = path, originalRef, modifiedRef } = file;
  return Promise.all([
    originalRef ? read(originalRef, origPath) : undefined,
    modifiedRef ? read(modifiedRef, path) : undefined,
  ]);
}

async function readVersion(sessionId: string, file: ReviewFile) {
  if (!isWorking(file)) return "";
  const version = (await checkVersions(sessionId, [file])).get(file.key);
  if (!version) throw new Error("It is no longer listed.");
  return version;
}

export async function readDiff(sessionId: string, file: ReviewFile): Promise<FileDiff> {
  const lines = { old: 0, new: 0 };
  const image = IMAGE.test(file.path) && (!file.origPath || IMAGE.test(file.origPath));
  // Read the version of an image before its bytes. A change between them then counts as unread.
  let version = image ? await readVersion(sessionId, file) : undefined;
  try {
    if (version !== undefined) {
      const read = (ref: string, path: string) => api.getGitFileRaw(sessionId, ref, path);
      const [before, after] = await sides(file, read);
      return { kind: "image", old: before, new: after, lines, version };
    }
    const read = (ref: string, path: string) => api.getGitFile(sessionId, ref, path);
    const [before, after] = await sides(file, read);
    const texts = { old: before?.content ?? "", new: after?.content ?? "" };
    return {
      kind: "text",
      ...texts,
      link: !!(before?.link || after?.link),
      lines: { old: lineCount(texts.old), new: lineCount(texts.new) },
      version: versionOf(before?.hash, after?.hash),
    };
  } catch (error) {
    const tooLarge = error instanceof ApiError && error.status === 413;
    if (!(tooLarge || (error instanceof ApiError && error.status === 415))) throw error;
    version ??= await readVersion(sessionId, file);
    const patch = tooLarge && !image && !!file.originalRef && !!file.modifiedRef;
    return { kind: "none", message: error.message, patch, lines, version };
  }
}

export async function readPatch(sessionId: string, file: ReviewFile) {
  const { path, context, originalRef = "", modifiedRef = "" } = file;
  const side: Record<string, string> = isWorking(file)
    ? { staged: String(context === "staged") }
    : { commitA: originalRef, commitB: modifiedRef };
  return (await api.getGitDiff(sessionId, { ...side, path })).diff;
}

export async function checkVersions(sessionId: string, files: ReviewFile[]) {
  const versions = new Map<string, string | null>();
  for (const base of new Set(files.flatMap((f) => f.base ?? []))) {
    const comparison = await api.getGitDiffStat(sessionId, "HEAD", base);
    const current = new Set(comparisonFiles(comparison, "HEAD", base).map((f) => f.key));
    for (const file of files) {
      if (file.base === base && !current.has(file.key)) versions.set(file.key, null);
    }
  }
  const working = files.filter(isWorking);
  if (!working.length) return versions;
  const paths = [...new Set(working.map((f) => f.path))];
  const status = await api.getGitVersions(sessionId, paths);
  const hashes = new Map(workingFiles(status).map((f) => [f.key, f.hashes]));
  for (const { key } of working) versions.set(key, hashes.get(key) ?? null);
  return versions;
}
