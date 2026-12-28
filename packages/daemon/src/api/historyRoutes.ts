import { type HistoryQuery, historyProblem } from "../../../core/src/history";
import { readHistory } from "../db/history";
import { getProviderDefinition, isProviderId } from "../providers/registry";
import type { RouteContext } from "./routes";

function failure(status: number, error: string) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function handleHistory(
  req: Request,
  { db }: Pick<RouteContext, "db">,
  sessionId: string
) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return failure(400, "Invalid JSON in request body");
  }
  const error = historyProblem(body);
  if (error) return failure(400, error);
  const query = body as HistoryQuery;
  const saved = db.getSession(sessionId);
  if (!saved) return failure(404, "Session not found.");
  const caps = isProviderId(saved.provider) && getProviderDefinition(saved.provider).capabilities;
  if (
    !(caps && (caps.supportsTranscriptTailing || (query.view === "events" && caps.nativeHooks)))
  ) {
    return failure(422, "This provider does not record this history.");
  }
  const page = db.db.transaction(() => readHistory(db.db, sessionId, query))();
  if (!page) return failure(404, "History entry not found in this session.");
  return Response.json(page, { headers: { "Cache-Control": "no-store" } });
}
