import {
  MAX_SESSION_QUERY_LENGTH,
  normalizeSessionTags,
  type SessionListQuery,
  SessionTagError,
} from "@codepiper/core/src/sessionLibrary";
import type { RouteContext } from "./routes";
import type { WebSocketManager } from "./ws";

export function parseSessionListQuery(req: Request): SessionListQuery | Response {
  const params = new URL(req.url).searchParams;
  const query: SessionListQuery = {};
  for (const key of ["q", "tag", "provider", "status"] as const) {
    const values = params.getAll(key);
    if (values.length > 1) {
      return Response.json({ error: `Supply only one ${key} filter.` }, { status: 400 });
    }
    const value = values[0];
    if (value === undefined) continue;
    if (value.length > MAX_SESSION_QUERY_LENGTH) {
      return Response.json(
        { error: `Use up to ${MAX_SESSION_QUERY_LENGTH} characters for ${key}.` },
        { status: 400 }
      );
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
