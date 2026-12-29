import { HISTORY_SOURCES, type HistoryQuery, historyProblem } from "../../../core/src/history";
import { readEvents, readHistory } from "../db/history";
import { getProviderDefinition, isProviderId } from "../providers/registry";
import type { RouteContext } from "./routes";

const MAX_EVENTS = 500;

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

export async function handleGetEvents(
  req: Request,
  { db }: Pick<RouteContext, "db">,
  sessionId: string
): Promise<Response> {
  const params = new URL(req.url).searchParams;
  const numbers: { since?: number; before?: number; limit?: number } = {};
  for (const name of ["since", "before", "limit"] as const) {
    const value = params.get(name);
    if (!value) continue;
    const number = Number(value);
    if (!(/^\d+$/.test(value) && Number.isSafeInteger(number)) || (name === "limit" && !number))
      return failure(400, `Use a whole number for ${name}.`);
    numbers[name] = number;
  }
  const source = HISTORY_SOURCES.find((value) => value === params.get("source"));
  if (params.get("source") && !source)
    return failure(400, "Use a hook, transcript, pty or statusline source.");
  const type = params.get("type");
  const order = params.get("order") || "asc";
  if (order !== "asc" && order !== "desc") return failure(400, "Use asc or desc as order.");
  if (!db.getSession(sessionId)) return failure(404, "Session not found.");
  const page = readEvents(db.db, sessionId, {
    ...numbers,
    limit: Math.min(numbers.limit ?? MAX_EVENTS, MAX_EVENTS),
    order,
    ...(source && { source }),
    ...(type && { type }),
  });
  return Response.json(page, { headers: { "Cache-Control": "no-store" } });
}
