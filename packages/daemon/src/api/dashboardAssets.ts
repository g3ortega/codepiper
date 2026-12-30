import type { BunFile } from "bun";
import { addSecurityHeaders } from "../auth/authMiddleware";

export function chooseGzip(accept: string | null, available: boolean) {
  const qualities = new Map<string, number>();
  for (const part of accept?.toLowerCase().split(",") ?? []) {
    const [name, parameter] = part.trim().split(/\s*;\s*/);
    if (!name) continue;
    const value =
      parameter === undefined
        ? 1
        : Number(parameter.match(/^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/)?.[1] ?? 0);
    qualities.set(name, value);
  }
  const wildcard = qualities.get("*");
  const gzip = available ? (qualities.get("gzip") ?? wildcard ?? 0) : 0;
  const identity = qualities.get("identity") ?? (wildcard === 0 ? 0 : undefined);
  if (gzip > 0 && gzip >= (identity ?? 0)) return "gzip";
  return identity === 0 ? "unacceptable" : "identity";
}

const variants = new Map<string, Promise<boolean>>();

async function matchesBundle(file: BunFile, compressed: BunFile) {
  if (compressed.size < 18 || compressed.size >= file.size || file.size > 8 * 1024 * 1024)
    return false;
  // npm can extract the gzip variant first. Use times only to invalidate the cache.
  const key = JSON.stringify([
    file.name,
    file.size,
    file.lastModified,
    compressed.size,
    compressed.lastModified,
  ]);
  const cached = variants.get(key);
  if (cached) return cached;
  const checked = (async () => {
    // Our build emits one gzip member. Its trailer records the original size and CRC.
    const trailer = new DataView(await compressed.slice(compressed.size - 8).arrayBuffer());
    if (trailer.getUint32(4, true) !== file.size) return false;
    return trailer.getUint32(0, true) === Bun.hash.crc32(await file.bytes());
  })().catch(() => {
    variants.delete(key);
    return false;
  });
  if (variants.size >= 64) variants.clear();
  variants.set(key, checked);
  return checked;
}

export async function dashboardAsset(
  req: Request,
  relativePath: string,
  file: BunFile,
  canRead: (path: string) => boolean
) {
  if (
    !(
      ["GET", "HEAD"].includes(req.method) &&
      /^assets\/[\w.-]+-[\w-]{8,}\.(js|css)$/.test(relativePath) &&
      file.name
    )
  ) {
    return addSecurityHeaders(new Response(file));
  }
  const gzipPath = `${file.name}.gz`;
  const compressed = Bun.file(gzipPath);
  const accept = req.headers.get("Accept-Encoding");
  const available =
    chooseGzip(accept, true) === "gzip" &&
    !req.headers.has("Range") &&
    (await compressed.exists()) &&
    canRead(gzipPath) &&
    (await matchesBundle(file, compressed));
  const coding = chooseGzip(accept, available);
  if (coding === "unacceptable")
    return addSecurityHeaders(
      new Response(null, { status: 406, headers: { Vary: "Accept-Encoding" } })
    );

  const tag = `"${relativePath}-${file.size}-${file.lastModified}"`;
  const unchanged = req.headers
    .get("If-None-Match")
    ?.split(",")
    .some((v) => v.trim() === "*" || v.trim().replace(/^W\//, "") === tag);
  const variant = coding === "gzip" ? compressed : file;
  const headers = new Headers({
    ETag: `W/${tag}`,
    Vary: "Accept-Encoding",
    "Content-Type": file.type,
  });
  if (coding === "gzip") headers.set("Content-Encoding", "gzip");
  if (!unchanged) headers.set("Content-Length", String(variant.size));
  const response = addSecurityHeaders(
    new Response(unchanged || req.method === "HEAD" ? null : variant, {
      headers,
      status: unchanged ? 304 : 200,
    })
  );
  // Only content-addressed frontend assets can opt out of the default no-store policy.
  response.headers.set("Cache-Control", "public, max-age=31536000, immutable");
  return response;
}
