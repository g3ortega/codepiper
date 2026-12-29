/**
 * Git API route handlers
 *
 * Provides git status, log, diff, file content, and staging operations
 * scoped to a session's working directory.
 */

import { isRecord } from "../../../core";
import {
  FilesChangedError,
  GitFileError,
  GitUtils,
  validateFilePath,
  validateGitRef,
} from "../git/gitUtils";
import { inspectRetainedWorktrees } from "../git/retainedWorktrees";
import { verifySessionWorktree, WorktreeIdentityError } from "../git/worktreeIdentity";
import type { RouteContext } from "./routes";
import { validateCwd } from "./validation";

const IMAGE_MIME_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  ico: "image/x-icon",
  bmp: "image/bmp",
  avif: "image/avif",
  // SVG intentionally excluded — serving as image/svg+xml enables XSS via inline scripts
};

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function getSessionCwd(
  ctx: RouteContext,
  sessionId: string
): Promise<{ cwd: string } | Response> {
  const session = ctx.sessionManager.getSession(sessionId) ?? ctx.db.getSession(sessionId);
  if (!session) {
    return Response.json({ error: `Session not found: ${sessionId}` }, { status: 404 });
  }
  try {
    await verifySessionWorktree(session);
    return {
      cwd: session.metadata?.worktree ? session.cwd : await GitUtils.getRepoRoot(session.cwd),
    };
  } catch (error) {
    if (error instanceof WorktreeIdentityError) {
      return Response.json({ error: error.message }, { status: 409 });
    }
    return Response.json({ error: "Session directory is not a git repository" }, { status: 400 });
  }
}

export async function handleRetainedWorktrees(req: Request, _ctx: RouteContext): Promise<Response> {
  const headers = { "Cache-Control": "no-store" };
  const body: unknown = await req.json().catch(() => null);
  if (
    !isRecord(body) ||
    Object.keys(body).length !== 1 ||
    typeof body.cwd !== "string" ||
    !validateCwd(body.cwd).valid ||
    /\p{Cc}/u.test(body.cwd)
  ) {
    return Response.json(
      { error: "Supply only cwd as an absolute repository directory." },
      { status: 400, headers }
    );
  }
  try {
    return Response.json(await inspectRetainedWorktrees(body.cwd, req.signal), { headers });
  } catch {
    return Response.json(
      { error: "Could not read the source repository. Check the directory and Git access." },
      { status: 422, headers }
    );
  }
}

function fileError(error: unknown) {
  if (error instanceof GitFileError) {
    const { message, status, retry } = error;
    return Response.json({ error: message, ...(retry && { retry }) }, { status });
  }
  return Response.json({ error: "Unable to read file at this revision" }, { status: 500 });
}

/**
 * Shared setup for git file endpoints: resolves session cwd, checks git repo,
 * and extracts/validates ref + path query params.
 */
async function resolveGitFileParams(
  req: Request,
  ctx: RouteContext,
  sessionId: string
): Promise<{ cwd: string; ref: string; filePath: string } | Response> {
  const result = await getSessionCwd(ctx, sessionId);
  if (result instanceof Response) return result;

  const url = new URL(req.url);
  const ref = url.searchParams.get("ref");
  const filePath = url.searchParams.get("path");

  if (!(ref && filePath)) {
    return Response.json({ error: "Missing required query params: ref and path" }, { status: 400 });
  }

  try {
    validateGitRef(ref);
    validateFilePath(filePath);
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Invalid input";
    return Response.json({ error: msg }, { status: 400 });
  }

  return { cwd: result.cwd, ref, filePath };
}

async function statusReply(ctx: RouteContext, sessionId: string, hashed?: string[]) {
  const result = await getSessionCwd(ctx, sessionId);
  if (result instanceof Response) return result;

  try {
    return Response.json(
      await Promise.allKeyed({
        status: GitUtils.getStatus(result.cwd, hashed),
        branch: GitUtils.getCurrentBranch(result.cwd),
        head: GitUtils.getHead(result.cwd),
      })
    );
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Unknown error";
    return Response.json({ error: msg }, { status: 500 });
  }
}

/**
 * GET /sessions/:id/git/status
 */
export function handleGitStatus(_req: Request, ctx: RouteContext, sessionId: string) {
  return statusReply(ctx, sessionId);
}

/**
 * POST /sessions/:id/git/versions — body: { paths: string[] }
 * The status, with `workTreeHash` for the paths of files that a review holds.
 */
export async function handleGitVersions(req: Request, ctx: RouteContext, sessionId: string) {
  const body: unknown = await req.json().catch(() => null);
  if (!isRecord(body))
    return Response.json({ error: "Invalid JSON in request body" }, { status: 400 });
  return pathsError(body.paths) ?? statusReply(ctx, sessionId, body.paths as string[]);
}

/**
 * GET /sessions/:id/git/branches
 */
export async function handleGitBranches(
  _req: Request,
  ctx: RouteContext,
  sessionId: string
): Promise<Response> {
  const result = await getSessionCwd(ctx, sessionId);
  if (result instanceof Response) return result;

  try {
    const [branches, currentBranch] = await Promise.all([
      GitUtils.listBranches(result.cwd),
      GitUtils.getCurrentBranch(result.cwd),
    ]);
    return Response.json({ branches, currentBranch });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Unknown error";
    return Response.json({ error: msg }, { status: 500 });
  }
}

/**
 * GET /sessions/:id/git/log?limit=50
 */
export async function handleGitLog(
  req: Request,
  ctx: RouteContext,
  sessionId: string
): Promise<Response> {
  const result = await getSessionCwd(ctx, sessionId);
  if (result instanceof Response) return result;

  const url = new URL(req.url);
  const limit = Number(url.searchParams.get("limit") || "50");

  if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
    return Response.json({ error: "Limit must be between 1 and 500" }, { status: 400 });
  }
  try {
    const log = await GitUtils.getLog(result.cwd, { limit });
    return Response.json({ log });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Unknown error";
    return Response.json({ error: msg }, { status: 500 });
  }
}

/**
 * GET /sessions/:id/git/diff?staged=true&commit=abc&commitA=x&commitB=y&path=file.ts
 */
export async function handleGitDiff(
  req: Request,
  ctx: RouteContext,
  sessionId: string
): Promise<Response> {
  const result = await getSessionCwd(ctx, sessionId);
  if (result instanceof Response) return result;

  const url = new URL(req.url);
  const staged = url.searchParams.get("staged") === "true";
  const commit = url.searchParams.get("commit");
  const commitA = url.searchParams.get("commitA");
  const commitB = url.searchParams.get("commitB");
  const filePath = url.searchParams.get("path") || undefined;

  try {
    // Validate refs and paths
    if (commit) validateGitRef(commit);
    if (commitA) validateGitRef(commitA);
    if (commitB) validateGitRef(commitB);
    if (filePath) validateFilePath(filePath);
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Invalid input";
    return Response.json({ error: msg }, { status: 400 });
  }

  try {
    let diff: string;

    if (commit) {
      diff = await GitUtils.getCommitDiff(result.cwd, commit, filePath);
    } else {
      diff = await GitUtils.getDiff(result.cwd, {
        staged,
        commitA: commitA || undefined,
        commitB: commitB || undefined,
        path: filePath,
      });
    }

    return Response.json({ diff });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Unknown error";
    return Response.json({ error: msg }, { status: 500 });
  }
}

/**
 * GET /sessions/:id/git/file?ref=HEAD&path=src/foo.ts
 * Use ref=WORKING_TREE to read the file from the on-disk working tree.
 */
export async function handleGitFile(
  req: Request,
  ctx: RouteContext,
  sessionId: string
): Promise<Response> {
  const params = await resolveGitFileParams(req, ctx, sessionId);
  if (params instanceof Response) return params;

  try {
    const { content, hash, link } = await GitUtils.getFileAtRef(
      params.cwd,
      params.ref,
      params.filePath
    );
    return Response.json(
      { content, hash, ...(link && { link }) },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return fileError(error);
  }
}

/**
 * GET /sessions/:id/git/diff-stat?ref=abc123[&base=main]
 */
export async function handleGitDiffStat(
  req: Request,
  ctx: RouteContext,
  sessionId: string
): Promise<Response> {
  const result = await getSessionCwd(ctx, sessionId);
  if (result instanceof Response) return result;

  const url = new URL(req.url);
  const ref = url.searchParams.get("ref");
  const base = url.searchParams.get("base");

  if (!(base || ref))
    return Response.json({ error: "Missing required query param: ref" }, { status: 400 });
  try {
    if (base) validateGitRef(base);
    if (ref) validateGitRef(ref);
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Invalid input" },
      { status: 400 }
    );
  }
  try {
    return Response.json(
      await GitUtils.getComparison(result.cwd, ref || "HEAD", base || undefined)
    );
  } catch {
    return Response.json(
      { error: "Unable to compare revisions. Check the refs and shared history." },
      { status: 422 }
    );
  }
}

/**
 * GET /sessions/:id/git/file-raw?ref=HEAD&path=src/image.png
 * Returns raw file bytes with appropriate Content-Type.
 */
export async function handleGitFileRaw(
  req: Request,
  ctx: RouteContext,
  sessionId: string
): Promise<Response> {
  const params = await resolveGitFileParams(req, ctx, sessionId);
  if (params instanceof Response) return params;

  try {
    const { bytes, link } = await GitUtils.getFileAtRefRaw(params.cwd, params.ref, params.filePath);
    if (link) throw new GitFileError("This is a symbolic link.", 415);
    const ext = params.filePath.split(".").pop()?.toLowerCase() || "";
    const contentType =
      (Object.hasOwn(IMAGE_MIME_TYPES, ext) ? IMAGE_MIME_TYPES[ext] : undefined) ??
      "application/octet-stream";
    return new Response(toArrayBuffer(bytes), {
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return fileError(error);
  }
}

function pathsError(paths: unknown) {
  if (!Array.isArray(paths))
    return Response.json({ error: "Missing required field: paths" }, { status: 400 });
  try {
    for (const path of paths) {
      if (typeof path !== "string") throw new Error("Each path must be a string");
      validateFilePath(path);
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Invalid input";
    return Response.json({ error: msg }, { status: 400 });
  }
}

async function changeIndex(
  action: typeof GitUtils.stageFiles,
  req: Request,
  ctx: RouteContext,
  sessionId: string
): Promise<Response> {
  const body: unknown = await req.json().catch(() => undefined);
  if (body === undefined)
    return Response.json({ error: "Invalid JSON in request body" }, { status: 400 });
  const { paths, expected = {} } = isRecord(body) ? body : {};
  if (!Array.isArray(paths) || paths.length === 0) {
    return Response.json(
      { error: "Missing required field: paths (non-empty array)" },
      { status: 400 }
    );
  }
  const invalid = pathsError(paths);
  if (invalid) return invalid;
  if (
    !isRecord(expected) ||
    Object.entries(expected).some(
      ([path, hash]) => !paths.includes(path) || (hash !== null && typeof hash !== "string")
    )
  )
    return Response.json(
      { error: "expected must give a hash or null for paths in the list" },
      { status: 400 }
    );

  const result = await getSessionCwd(ctx, sessionId);
  if (result instanceof Response) return result;
  try {
    await action(result.cwd, paths, expected as Record<string, string | null>);
    return Response.json({ success: true });
  } catch (error) {
    if (error instanceof FilesChangedError)
      return Response.json({ error: error.message, changed: error.changed }, { status: 409 });
    const msg = error instanceof Error ? error.message : "Unknown error";
    return Response.json({ error: msg }, { status: 500 });
  }
}

/**
 * POST /sessions/:id/git/stage — body: { paths: string[], expected?: { [path]: hash | null } }
 */
export function handleGitStage(req: Request, ctx: RouteContext, sessionId: string) {
  return changeIndex(GitUtils.stageFiles, req, ctx, sessionId);
}

/**
 * POST /sessions/:id/git/unstage — body: { paths: string[] }
 */
export function handleGitUnstage(req: Request, ctx: RouteContext, sessionId: string) {
  return changeIndex(GitUtils.unstageFiles, req, ctx, sessionId);
}
