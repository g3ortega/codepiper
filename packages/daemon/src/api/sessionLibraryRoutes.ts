import {
  MAX_SESSION_QUERY_LENGTH,
  normalizeSessionTags,
  type SessionListQuery,
  SessionTagError,
} from "../../../core/src/sessionLibrary";
import type { RouteContext } from "./routes";
import type { WebSocketManager } from "./ws";

export function parseSessionListQuery(req: Request): SessionListQuery | Response {
  const params = new URL(req.url).searchParams;
  const query: SessionListQuery = {};
  const kept = params.getAll("kept");
  if (kept.length) {
    if (kept.length !== 1 || kept[0] !== "1")
      return Response.json({ error: "Use kept=1 once to select kept sessions." }, { status: 400 });
    query.kept = true;
  }
  for (const key of ["q", "tag", "provider", "status", "project"] as const) {
    const values = params.getAll(key);
    if (values.length > 1) {
      return Response.json({ error: `Supply only one ${key} filter.` }, { status: 400 });
    }
    const value = values[0];
    if (value === undefined) continue;
    const limit = key === "project" ? 4096 : MAX_SESSION_QUERY_LENGTH;
    if (value.length > limit) {
      return Response.json({ error: `Use up to ${limit} characters for ${key}.` }, { status: 400 });
    }
    if (key === "project" && (!value.startsWith("/") || value.includes("\0"))) {
      return Response.json({ error: "Use an absolute project path." }, { status: 400 });
    }
    if (value.trim()) query[key] = value;
  }

  if (query.tag) {
    try {
      normalizeSessionTags([query.tag]);
    } catch (error) {
      if (error instanceof SessionTagError) {
        return Response.json({ error: error.message }, { status: 400 });
      }
      throw error;
    }
  }
  return query;
}

export async function handleUpdateSessionKeep(
  req: Request,
  ctx: Pick<RouteContext, "db">,
  sessionId: string,
  ws: Pick<WebSocketManager, "broadcastSessionChange">
) {
  const body: unknown = await req.json().catch(() => null);
  if (
    !body ||
    typeof body !== "object" ||
    !("kept" in body) ||
    typeof body.kept !== "boolean" ||
    Object.keys(body).length !== 1
  ) {
    return Response.json({ error: "Supply kept as a boolean." }, { status: 400 });
  }
  const { kept } = body;
  const changed = ctx.db.setSessionKept(sessionId, kept);
  if (changed === undefined) return Response.json({ error: "Session not found." }, { status: 404 });
  if (changed) ws.broadcastSessionChange({ type: "session_keep_updated", sessionId, kept });
  return Response.json({ kept });
}

export async function handleUpdateSessionTags(
  req: Request,
  ctx: Pick<RouteContext, "db">,
  sessionId: string,
  ws: Pick<WebSocketManager, "broadcastSessionChange">
): Promise<Response> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON in request body" }, { status: 400 });
  }
  if (!(body && typeof body === "object" && "tags" in body && Array.isArray(body.tags))) {
    return Response.json({ error: "Supply tags as an array of strings." }, { status: 400 });
  }

  let tags: string[] | undefined;
  try {
    tags = ctx.db.replaceSessionTags(sessionId, body.tags);
  } catch (error) {
    if (error instanceof SessionTagError) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }
  if (!tags) {
    return Response.json({ error: `Session not found: ${sessionId}` }, { status: 404 });
  }

  ws.broadcastSessionChange({ type: "session_tags_updated", sessionId, tags });
  return Response.json({ tags });
}
