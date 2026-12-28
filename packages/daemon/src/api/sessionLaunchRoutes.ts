import { statSync } from "node:fs";
import { isLaunchId, LAUNCH_HEADER } from "@codepiper/core/src/sessionLaunch";
import type { CreateSessionOptions } from "../sessions/sessionManager";
import type { RouteContext } from "./routes";

const headers = { "Cache-Control": "no-store" };

function error(message: string, status: number): Response {
  return Response.json({ error: message }, { status, headers });
}

export function readSessionLaunchId(req: Request): string | undefined | Response {
  const id = req.headers.get(LAUNCH_HEADER);
  if (id === null) return;
  return isLaunchId(id) ? id : error(`Use a lowercase UUID v4 for ${LAUNCH_HEADER}.`, 400);
}

export async function handleGetSessionLaunch(
  _req: Request,
  ctx: Pick<RouteContext, "db">,
  launchId: string
): Promise<Response> {
  if (!isLaunchId(launchId)) return error("Use a lowercase UUID v4 launch ID.", 400);
  const launch = ctx.db.sessionLaunches.get(launchId);
  return launch ? Response.json({ launch }, { headers }) : error("Session launch not found.", 404);
}

export function sessionLaunchConflict(
  ctx: Pick<RouteContext, "db">,
  launchId: string
): Response | undefined {
  const launch = ctx.db.sessionLaunches.get(launchId);
  if (launch) {
    return Response.json(
      { error: "This session launch was already recorded. Check its status.", launch },
      { status: 409, headers }
    );
  }
}

export async function createSessionForLaunch(
  ctx: Pick<RouteContext, "db" | "sessionManager">,
  launchId: string,
  options: CreateSessionOptions
): Promise<Response> {
  if (!ctx.sessionManager.canStart(1)) {
    return error("Session limit reached. Stop another session first.", 409);
  }
  try {
    if (!statSync(options.cwd).isDirectory()) return error("Choose a working directory.", 422);
  } catch {
    return error("Cannot access the working directory.", 422);
  }

  const sessionId = crypto.randomUUID();
  const { sessionLaunches } = ctx.db;
  try {
    if (!sessionLaunches.reserve(launchId, sessionId)) {
      return sessionLaunchConflict(ctx, launchId) ?? error("Could not confirm launch status.", 500);
    }
  } catch {
    return error("Could not record the launch. No terminal was started.", 500);
  }

  let failed = true;
  try {
    const session = await ctx.sessionManager.createSession({
      ...options,
      sessionIdOverride: sessionId,
    });
    failed = false;
    return Response.json({ session }, { status: 201, headers });
  } catch {
    return error("Could not confirm session startup. Check the launch reference.", 500);
  } finally {
    sessionLaunches.finish(sessionId, failed);
  }
}
