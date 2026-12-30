import * as fs from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { isRecord } from "../../../core";
import { GitUtils, validateFilePath } from "../git/gitUtils";
import { verifySessionWorktree, WorktreeIdentityError } from "../git/worktreeIdentity";
import type { RouteContext } from "./routes";
import { hasAnyDefinedField, jsonError, parseJsonBody } from "./routeUtils";
import { getErrorMessage, isSqliteUniqueConstraintError } from "./sqliteErrors";
import { validateCwd } from "./validation";

const folderNames = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const pageSize = 50;

function searchKey(value: string) {
  return value.normalize("NFC").toLowerCase();
}

function validPath(path: string) {
  return validateCwd(path).valid && !/[\r\n]/.test(path);
}

async function workspacePathError(path: string) {
  if (!validPath(path))
    return jsonError(400, "Use an absolute directory without .. or line breaks.");
  const entry = await fs.promises.stat(path).catch(() => null);
  if (!entry) return jsonError(400, `Directory does not exist: ${path}`);
  if (!entry.isDirectory()) return jsonError(400, "Choose a folder instead of a file.");
}

export async function handleBrowseFolders(req: Request): Promise<Response> {
  const parsed = await parseJsonBody<unknown>(req);
  if (!parsed.ok) return parsed.response;
  if (!isRecord(parsed.body)) return jsonError(400, "Expected a JSON object.");
  const { path = "~", query = "", hidden = false, offset = 0 } = parsed.body;
  if (
    typeof path !== "string" ||
    typeof query !== "string" ||
    query.length > 255 ||
    query.includes("/") ||
    typeof hidden !== "boolean" ||
    typeof offset !== "number" ||
    !Number.isSafeInteger(offset) ||
    offset < 0
  ) {
    return jsonError(400, "Invalid folder search.");
  }
  const absolute = path === "~" || path.startsWith("~/") ? homedir() + path.slice(1) : path;
  if (!validPath(absolute)) {
    return jsonError(400, "Use an absolute directory or start with ~/.");
  }
  const directory = resolve(absolute);
  const term = searchKey(query);
  try {
    const entries = await fs.promises.readdir(directory, { withFileTypes: true });
    const candidates = entries
      .filter(({ name }) => (hidden || !name.startsWith(".")) && !/[\r\n]/.test(name))
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => ({ entry, match: searchKey(entry.name).indexOf(term) }))
      .filter(({ match }) => match >= 0)
      .sort(
        (a, b) =>
          Number(b.entry.name === query) - Number(a.entry.name === query) ||
          a.match - b.match ||
          folderNames.compare(a.entry.name, b.entry.name) ||
          a.entry.name.localeCompare(b.entry.name)
      );
    const folders: { name: string; linked: boolean }[] = [];
    let skipped = 0;
    let nextOffset: number | null = null;
    for (const { entry } of candidates) {
      const linked = entry.isSymbolicLink();
      if (linked) {
        // Keep the name the user sees. Skip broken links and links to files.
        const target = await fs.promises.stat(join(directory, entry.name)).catch(() => null);
        if (!target?.isDirectory()) continue;
      }
      if (skipped++ < offset) continue;
      if (folders.length === pageSize) {
        nextOffset = offset + folders.length;
        break;
      }
      folders.push({ name: entry.name, linked });
    }
    return Response.json(
      { directory, folders, nextOffset },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM") return jsonError(403, "Cannot read this folder.");
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") {
      return jsonError(404, "Folder not found.");
    }
    return jsonError(503, "Could not list folders.");
  }
}

const pathPageSize = 30;

function usableName(path: string) {
  return !/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}\uFFFD]/u.test(path);
}

function matchingPaths(names: string[], prefix: string, query: string) {
  const term = searchKey(query.trim());
  const words = [...new Set(term.split(/\s+/))];
  const matches = (path: string) => words.every((word) => path.includes(word));
  const candidates = new Set<string>();
  for (const name of names) {
    if (!name.startsWith(prefix) || name.length <= prefix.length || !usableName(name)) continue;
    if (!term) {
      const slash = name.indexOf("/", prefix.length);
      candidates.add(slash < 0 ? name : name.slice(0, slash + 1));
      continue;
    }
    if (!matches(searchKey(name.slice(prefix.length)))) continue;
    candidates.add(name);
    // Git lists files. Include matching ancestors once, stopping when a word drops out.
    let slash = name.lastIndexOf("/");
    while (slash > prefix.length) {
      const folder = name.slice(0, slash + 1);
      if (candidates.has(folder) || !matches(searchKey(folder.slice(prefix.length)))) break;
      candidates.add(folder);
      slash = name.lastIndexOf("/", slash - 1);
    }
  }
  function rank(path: string) {
    if (!term) return Number(!path.endsWith("/"));
    const local = searchKey(path.slice(prefix.length));
    if (local === term) return 0;
    const name = basename(local);
    if (name === term) return 1;
    if (name.startsWith(term)) return 2;
    return name.includes(term) ? 3 : 4;
  }
  return Array.from(candidates, (path) => ({ path, rank: rank(path) })).sort(
    (a, b) => a.rank - b.rank || folderNames.compare(a.path, b.path) || a.path.localeCompare(b.path)
  );
}

// Git also lists deleted files, symlinks and submodules. Check every parent
// once per request and never descend through a link.
function createPathCheck(cwd: string, signal: AbortSignal) {
  const folders = new Map<string, boolean>();
  return async (path: string) => {
    const parts = path.split("/");
    const file = parts.pop();
    let current = cwd;
    for (const part of parts) {
      signal.throwIfAborted();
      current = join(current, part);
      if (!folders.has(current)) {
        const info = await fs.promises.lstat(current).catch(() => null);
        folders.set(current, info?.isDirectory() ?? false);
      }
      if (!folders.get(current)) return false;
    }
    return !file || (await fs.promises.lstat(join(current, file)).catch(() => null))?.isFile();
  };
}

export async function handleSessionPaths(req: Request, ctx: RouteContext, sessionId: string) {
  const headers = { "Cache-Control": "no-store" };
  const error = (status: number, message: string) =>
    Response.json({ error: message }, { status, headers });
  const body: unknown = await req.json().catch(() => null);
  if (
    !isRecord(body) ||
    Object.keys(body).some((key) => !["directory", "query", "offset"].includes(key))
  )
    return error(400, "Expected a relative folder, search text and offset.");
  const { directory = "", query = "", offset = 0 } = body;
  if (
    typeof directory !== "string" ||
    !usableName(directory) ||
    typeof query !== "string" ||
    !usableName(query) ||
    query.length > 1024 ||
    typeof offset !== "number" ||
    !Number.isSafeInteger(offset) ||
    offset < 0
  )
    return error(400, "Invalid path search.");
  try {
    if (directory) validateFilePath(directory);
  } catch {
    return error(400, "Choose a folder inside this session.");
  }
  const session = ctx.sessionManager.getSession(sessionId) ?? ctx.db.getSession(sessionId);
  if (!session) return error(404, "Session not found.");
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(8_000)]);
  const prefix = directory ? `${directory}/` : "";
  try {
    signal.throwIfAborted();
    await verifySessionWorktree(session);
    const cwd = await fs.promises.realpath(session.cwd);
    const exists = createPathCheck(cwd, signal);
    if (!(await exists(prefix))) return error(404, "Folder not found.");
    const tracked = await GitUtils.listWorkingFiles(cwd, directory, signal);
    // A session can start in the user's home. Outside Git read just one visible level.
    if (!tracked && directory.split("/").some((part) => part.startsWith(".")))
      return error(404, "Folder not found.");
    const names =
      tracked ??
      (await fs.promises.readdir(join(cwd, directory), { withFileTypes: true }))
        .filter((item) => !item.name.startsWith(".") && (item.isDirectory() || item.isFile()))
        .map((item) => prefix + item.name + (item.isDirectory() ? "/" : ""));
    const paths: string[] = [];
    let nextOffset: number | null = null;
    let skipped = 0;
    signal.throwIfAborted();
    for (const { path } of matchingPaths(names, prefix, query)) {
      signal.throwIfAborted();
      if (tracked && !(await exists(path))) continue;
      if (skipped++ < offset) continue;
      if (paths.length === pathPageSize) {
        nextOffset = offset + paths.length;
        break;
      }
      paths.push(path);
    }
    return Response.json({ paths, nextOffset, git: !!tracked }, { headers });
  } catch (cause) {
    if (cause instanceof WorktreeIdentityError) return error(409, cause.message);
    const code = (cause as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return error(404, "Folder not found.");
    return error(503, "Could not list paths in this session.");
  }
}

export async function handleListWorkspaces(_req: Request, ctx: RouteContext): Promise<Response> {
  const workspaces = ctx.db.listWorkspaces();
  return Response.json({ workspaces });
}

export async function handleCreateWorkspace(req: Request, ctx: RouteContext): Promise<Response> {
  const parsed = await parseJsonBody<unknown>(req);
  if (!parsed.ok) {
    return parsed.response;
  }
  const { body } = parsed;
  if (!isRecord(body)) return jsonError(400, "Expected a JSON object.");

  if (!body.name || typeof body.name !== "string") {
    return jsonError(400, "Missing required field: name");
  }
  if (body.name.trim().length === 0) {
    return jsonError(400, "Field 'name' must not be empty");
  }
  if (body.name.length > 100) {
    return jsonError(400, "Name too long (max 100 chars)");
  }
  if (!body.path || typeof body.path !== "string") {
    return jsonError(400, "Missing required field: path");
  }
  const error = await workspacePathError(body.path);
  if (error) return error;

  const id = crypto.randomUUID();

  try {
    ctx.db.createWorkspace({ id, name: body.name, path: body.path });
    const workspace = ctx.db.getWorkspace(id);
    return Response.json({ workspace }, { status: 201 });
  } catch (error) {
    const msg = getErrorMessage(error);
    if (isSqliteUniqueConstraintError(error)) {
      return jsonError(409, `Workspace name already exists: ${body.name}`);
    }
    return jsonError(500, msg);
  }
}

export async function handleGetWorkspace(
  _req: Request,
  ctx: RouteContext,
  workspaceId: string
): Promise<Response> {
  const workspace = ctx.db.getWorkspace(workspaceId);
  if (!workspace) {
    return jsonError(404, `Workspace not found: ${workspaceId}`);
  }
  return Response.json({ workspace });
}

export async function handleUpdateWorkspace(
  req: Request,
  ctx: RouteContext,
  workspaceId: string
): Promise<Response> {
  const parsed = await parseJsonBody<unknown>(req);
  if (!parsed.ok) {
    return parsed.response;
  }
  const { body } = parsed;
  if (!isRecord(body)) return jsonError(400, "Expected a JSON object.");

  const existing = ctx.db.getWorkspace(workspaceId);
  if (!existing) {
    return jsonError(404, `Workspace not found: ${workspaceId}`);
  }

  if (body.name !== undefined && typeof body.name !== "string") {
    return jsonError(400, "name must be a string");
  }
  if (body.name !== undefined && body.name.trim().length === 0) {
    return jsonError(400, "name must not be empty");
  }
  if (body.name !== undefined && body.name.length > 100) {
    return jsonError(400, "Name too long (max 100 chars)");
  }
  if (body.path !== undefined) {
    if (typeof body.path !== "string") {
      return jsonError(400, "path must be a string");
    }
    const error = await workspacePathError(body.path);
    if (error) return error;
  }
  if (!hasAnyDefinedField(body, ["name", "path"])) {
    return jsonError(422, "At least one field must be provided: name or path");
  }

  try {
    ctx.db.updateWorkspace(workspaceId, {
      name: body.name,
      path: body.path,
    });
    const workspace = ctx.db.getWorkspace(workspaceId);
    return Response.json({ workspace });
  } catch (error) {
    const msg = getErrorMessage(error);
    if (isSqliteUniqueConstraintError(error)) {
      return jsonError(409, `Workspace name already exists: ${body.name}`);
    }
    return jsonError(500, msg);
  }
}

export async function handleDeleteWorkspace(
  _req: Request,
  ctx: RouteContext,
  workspaceId: string
): Promise<Response> {
  const existing = ctx.db.getWorkspace(workspaceId);
  if (!existing) {
    return jsonError(404, `Workspace not found: ${workspaceId}`);
  }

  ctx.db.deleteWorkspace(workspaceId);
  return Response.json({ success: true });
}
