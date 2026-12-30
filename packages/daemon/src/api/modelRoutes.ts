import { isModelId, launchModelError, requestedModel } from "../../../core/src/launchModel";
import { codexCatalog } from "../providers/codexCatalog";
import { readClaudeState } from "../sessions/claudeTurn";
import type { RouteContext } from "./routes";

const headers = { "Cache-Control": "no-store" };

export async function handleBundledModels() {
  const models = await codexCatalog();
  return models.length
    ? Response.json({ models }, { headers })
    : Response.json(
        {
          error:
            "Could not read the installed Codex model list. Enter a model ID or use the provider default.",
        },
        { status: 503, headers }
      );
}

type Context = {
  db: RouteContext["db"];
  sessionManager: Pick<RouteContext["sessionManager"], "getSession">;
};

function lookup(ctx: Context, id: string) {
  return ctx.sessionManager.getSession(id) ?? ctx.db.getSession(id);
}

function missing() {
  return Response.json({ error: "Session not found." }, { status: 404, headers });
}

export async function handleSwitchModel(_req: Request, ctx: Context, id: string) {
  const session = lookup(ctx, id);
  if (!session) return missing();
  const picker = session.provider === "opencode" ? "/models" : "/model";
  return Response.json(
    {
      error: `Remote model switching is not supported. Use ${picker} at an empty prompt in the terminal.`,
      provider: session.provider,
      supportsModelSwitch: false,
    },
    { status: 409, headers }
  );
}

function lastModel(db: Context["db"], id: string) {
  const observations = db.db.query<{ ts: number; model: unknown; eventId: number }, [string]>(
    `SELECT id AS eventId, ts, CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.message.model') END AS model
       FROM events
      WHERE session_id = ? AND source = 'transcript' AND type = 'assistant'
        AND model IS NOT NULL AND model NOT IN ('', 'unknown')
      ORDER BY ts DESC, id DESC`
  );
  const recent: Array<{ model: string; observedAt: string; eventId: number }> = [];
  let scanned = 0;
  for (const { eventId, model, ts } of observations.iterate(id)) {
    if (recent.length && ++scanned > 255) break;
    if (!isModelId(model) || model === recent.at(-1)?.model) continue;
    const date = new Date(ts);
    if (!Number.isFinite(date.getTime())) continue;
    recent.push({ eventId, model, observedAt: date.toISOString() });
    if (recent.length === 6) break;
  }
  const [last, ...previous] = recent;
  return last
    ? { ...last, source: "transcript", ...(previous.length && { previous }) }
    : { model: "unknown", source: "unknown" };
}

export async function handleGetModel(_req: Request, ctx: Context, id: string) {
  const session = lookup(ctx, id);
  if (!session) return missing();
  const choice = requestedModel(session);
  const requested = choice && !launchModelError(session.provider, choice);
  const { effort } = session.observed ?? readClaudeState(ctx.db, session).observed ?? {};
  return Response.json(
    {
      provider: session.provider,
      ...(requested && { launch: choice }),
      supportsModelSwitch: false,
      ...lastModel(ctx.db, id),
      ...(effort && { effort }),
    },
    { headers }
  );
}
