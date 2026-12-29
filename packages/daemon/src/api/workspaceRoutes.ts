import * as fs from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isRecord } from "../../../core";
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
