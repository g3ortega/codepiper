/**
 * Hooks ingestion endpoint
 *
 * Receives hook events from `codepiper hook-forward` and processes them.
 * Events are stored in database, emitted on event bus, and may trigger session state updates.
 */

import * as crypto from "node:crypto";
import { type EventBus, isRecord, type SessionHandle, type SessionStatus } from "../../../core";
import { getSessionDisplayName } from "../../../core/src/sessionLibrary";
import type { Database, UpdateSessionParams } from "../db/db";
import { notifySession } from "../notifications/sessionNotification";
import { getProviderDefinition, isProviderId } from "../providers/registry";
import type { AuditLogger } from "../sessions/auditLogger";
import { claudePrompt, fromCopy, idleDisposition } from "../sessions/claudeWaiting";
import type { PolicyEngine } from "../sessions/policyEngine";
import type { PolicyDecision } from "../sessions/policyTypes";
import type { SessionManager } from "../sessions/sessionManager";
import { isDangerousModeMetadata } from "../sessions/sessionManager";
import { countSubagentUsage } from "../sessions/subagentUsage";

export interface HookContext {
  db: Database;
  eventBus: EventBus;
  sessionManager?: SessionManager;
  policyEngine?: PolicyEngine;
  auditLogger?: AuditLogger;
  /** Shared daemon secret for authenticating hook requests */
  hookSecret?: string;
}

type HookData = Record<string, any>;

interface HookEventPayload {
  sessionId: string;
  event: string;
  data: HookData;
}

interface PermissionDecision {
  decision: "allow" | "deny" | "ask";
  allow: boolean;
  message?: string;
  denialMessage?: string;
}

const VALID_EVENT_TYPES = [
  "SessionStart",
  "UserPromptSubmit",
  "Notification",
  "Stop",
  "StopFailure",
  "Interrupt",
  "SubagentStop",
  "PermissionRequest",
];
const STOP_NOTIFICATION_EVENT_TYPE = "session.turn_completed";
const STOP_NOTIFICATION_TITLE = "Turn completed";
const FAILURE_NOTIFICATION_EVENT_TYPE = "session.turn_failed";
const PERMISSION_NOTIFICATION_EVENT_TYPE = "session.permission_required";
const PERMISSION_NOTIFICATION_TITLE = "Permission required";
const INPUT_REQUIRED_NOTIFICATION_EVENT_TYPE = "session.input_required";
const INPUT_REQUIRED_NOTIFICATION_TITLE = "Input required";

const textEncoder = new TextEncoder();

/**
 * Constant-time string comparison to prevent timing attacks.
 * Returns false for mismatched lengths without leaking which bytes differ.
 */
function timingSafeEquals(a: string, b: string): boolean {
  const bufA = textEncoder.encode(a);
  const bufB = textEncoder.encode(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function handleHookEvent(req: Request, ctx: HookContext): Promise<Response> {
  // Validate hook secret (authenticates that request comes from a codepiper-spawned process)
  if (ctx.hookSecret) {
    const providedSecret = req.headers.get("X-CodePiper-Secret");
    if (!(providedSecret && timingSafeEquals(ctx.hookSecret, providedSecret))) {
      return Response.json({ error: "Invalid or missing hook secret" }, { status: 403 });
    }
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON in request body" }, { status: 400 });
  }

  if (!isRecord(rawBody)) {
    return Response.json({ error: "Request body must be a JSON object" }, { status: 400 });
  }

  const sessionId = typeof rawBody.sessionId === "string" ? rawBody.sessionId : "";
  const event = typeof rawBody.event === "string" ? rawBody.event : "";
  const data = isRecord(rawBody.data) ? rawBody.data : {};

  const body: HookEventPayload = { sessionId, event, data };

  if (!body.sessionId) {
    return Response.json({ error: "Missing required field: sessionId" }, { status: 400 });
  }

  if (!body.event) {
    return Response.json({ error: "Missing required field: event" }, { status: 400 });
  }

  if (!VALID_EVENT_TYPES.includes(body.event)) {
    return Response.json(
      { error: `Unknown event type: ${body.event}. Valid types: ${VALID_EVENT_TYPES.join(", ")}` },
      { status: 400 }
    );
  }

  const manager = ctx.sessionManager;
  if (event === "SessionStart") {
    // Claude can start faster than the daemon saves the session that it started for.
    await manager?.launched(sessionId);
    manager?.captureClaudeConversation(sessionId, data);
  }
  const opened =
    event === "UserPromptSubmit" && (await manager?.captureShownConversation(sessionId, data));
  const session = ctx.db.getSession(body.sessionId);
  if (!session) {
    return Response.json({ error: `Session not found: ${body.sessionId}` }, { status: 404 });
  }

  // The text is already in the transcript.
  if (event === "UserPromptSubmit") delete data.prompt;
  // A copy of the conversation goes on without this terminal, and a provider can deliver its
  // last queued notification after the process exits. Neither says anything about this terminal.
  const live = isLive(session.status);
  let current = live && !fromCopy(ctx.db, session, data);
  const waiting = session.status === "NEEDS_PERMISSION";
  // A person can open a copy when its question is already there, or before it asks.
  const asks = event === "Notification" && claudePrompt(data) === "permission_prompt";
  if (live && !current && !waiting && asks)
    current = (await manager?.showsQuestion(sessionId)) ?? false;
  if (body.event === "PermissionRequest")
    return await handlePermissionRequest(body, ctx, session, current);
  if (!current) {
    recordAndEmit(ctx, sessionId, event, data, false);
    return Response.json({ success: true });
  }
  // The question of a subagent in the background stays open when the main turn ends.
  const asking = waiting && ((await manager?.showsQuestion(sessionId)) ?? false);
  switch (body.event) {
    case "SessionStart":
      return await handleSessionStart(body, ctx, asking);
    case "Notification":
      return handleNotification(body, ctx, asking);
    case "UserPromptSubmit":
      if (session.status === "NEEDS_INPUT") updateRuntime(ctx, sessionId, { status: "RUNNING" });
      recordAndEmit(ctx, sessionId, event, data);
      if (opened) await followTranscript(ctx, sessionId, data);
      return Response.json({ success: true });
    case "Interrupt":
      recordAndEmit(ctx, sessionId, event, data);
      return Response.json({ success: true });
    case "SubagentStop": {
      delete data.last_assistant_message;
      const eventId = recordAndEmit(ctx, sessionId, event, data);
      await countSubagentUsage(ctx.db, session, eventId, data.agent_transcript_path).catch(() =>
        console.warn(`Could not read the usage of a subagent for session ${sessionId}.`)
      );
      return Response.json({ success: true });
    }
    case "Stop":
    case "StopFailure":
      // Claude reports an idle prompt only after Stop, so an earlier wait is over.
      if ((waiting && !asking) || session.status === "NEEDS_INPUT")
        updateRuntime(ctx, sessionId, { status: "RUNNING" });
      return body.event === "Stop" ? handleStop(body, ctx) : handleStopFailure(body, ctx);
    default:
      return Response.json({ error: `Unhandled event type: ${body.event}` }, { status: 400 });
  }
}

/**
 * Insert an event into the database and emit it on the event bus.
 */
function recordAndEmit(
  ctx: HookContext,
  sessionId: string,
  type: string,
  payload: unknown,
  current = true
): number {
  const event = { sessionId, source: "hook" as const, type, timestamp: new Date(), payload };
  const id = ctx.db.insertEvent(event);
  if (current) ctx.sessionManager?.followClaude(sessionId, event);
  ctx.eventBus.emit("session:event", { id, ...event });
  return id;
}

const isLive = (status: SessionStatus) => status !== "STOPPED" && status !== "CRASHED";

function updateRuntime(
  ctx: HookContext,
  id: string,
  update: UpdateSessionParams & { status: SessionStatus }
) {
  ctx.db.updateSession(id, update);
  if (ctx.sessionManager?.getSession(id)) ctx.sessionManager.updateSessionStatus(id, update.status);
}

function waitForPermission(ctx: HookContext, id: string, opening: boolean) {
  updateRuntime(ctx, id, { status: "NEEDS_PERMISSION" });
  if (ctx.sessionManager?.getSession(id)) ctx.sessionManager.permissionAsked(id, opening);
}

async function handleSessionStart(
  { sessionId, data }: HookEventPayload,
  ctx: HookContext,
  asking: boolean
): Promise<Response> {
  if (!asking) updateRuntime(ctx, sessionId, { status: "RUNNING" });
  recordAndEmit(ctx, sessionId, "SessionStart", data);
  await followTranscript(ctx, sessionId, data);
  return Response.json({ success: true });
}

async function followTranscript(ctx: HookContext, id: string, { transcript_path: path }: HookData) {
  if (!path) return;
  ctx.db.updateSession(id, { transcriptPath: path });
  if (!ctx.sessionManager?.getSession(id)) return;
  try {
    await ctx.sessionManager.setTranscriptPath(id, path);
  } catch (error) {
    console.error(`Failed to start transcript tailer for session ${id}:`, error);
  }
}

function handleNotification(
  payload: HookEventPayload,
  ctx: HookContext,
  asking: boolean
): Response {
  const { sessionId, data } = payload;

  const prompt = claudePrompt(data);
  const idle =
    prompt === "idle_prompt" ? idleDisposition(ctx.db, sessionId, data.prompt_id) : undefined;
  if (idle === "stale") return Response.json({ success: true });
  if (prompt) {
    if (prompt === "permission_prompt") waitForPermission(ctx, sessionId, false);
    else if (!asking) updateRuntime(ctx, sessionId, { status: "NEEDS_INPUT" });
  }

  const sourceEventId = recordAndEmit(ctx, sessionId, "Notification", data);
  if (idle !== "alerted") maybeCreatePromptNotification(ctx, sessionId, sourceEventId, data);
  return Response.json({ success: true });
}

async function handlePermissionRequest(
  { sessionId, data }: HookEventPayload,
  ctx: HookContext,
  session: SessionHandle,
  current: boolean
): Promise<Response> {
  const tool = typeof data.tool_name === "string" ? data.tool_name : "unknown";
  const args = isRecord(data.tool_input) ? data.tool_input : {};

  let policyDecision: PolicyDecision;
  if (isDangerousModeMetadata(session.metadata)) {
    policyDecision = {
      action: "allow",
      reason: "Dangerous mode bypassed CodePiper policy checks",
    };
  } else if (ctx.policyEngine) {
    policyDecision = await ctx.policyEngine.evaluate(
      { sessionId, tool, args, cwd: session.cwd },
      ctx.db.getEffectivePolicies(sessionId)
    );
  } else {
    policyDecision = { action: "ask" };
  }

  // hook-forward gives this decision to Claude. Never answer by typing into the terminal:
  // each prompt has its own options, and "2" can mean "always allow".
  const decision = toPermissionDecision(policyDecision.action, policyDecision.reason);
  // Claude opens its question now and sends the matching Notification only seconds later.
  if (decision.decision === "ask" && current) waitForPermission(ctx, sessionId, true);
  const eventId = recordAndEmit(
    ctx,
    sessionId,
    "PermissionRequest",
    { ...data, decision, policyAction: policyDecision.action },
    current
  );
  ctx.auditLogger?.logDecision({
    sessionId,
    eventId,
    toolName: tool,
    args,
    decision: policyDecision,
  });

  return Response.json(decision);
}

function handleStop(payload: HookEventPayload, ctx: HookContext): Response {
  const { sessionId, data } = payload;
  const sourceEventId = recordAndEmit(ctx, sessionId, "Stop", data);
  maybeCreateStopNotification(ctx, sessionId, sourceEventId, data);
  return Response.json({ success: true });
}

/** Claude ends a turn with StopFailure instead of Stop when the API refused or failed. */
function handleStopFailure({ sessionId, data }: HookEventPayload, ctx: HookContext): Response {
  const sourceEventId = recordAndEmit(ctx, sessionId, "StopFailure", data);
  const session = ctx.db.getSession(sessionId);
  if (session) {
    const sessionLabel = getSessionDisplayName(session);
    const error = typeof data.error === "string" ? data.error : "unknown";
    notifySession(ctx, session, {
      sourceEventId,
      eventType: FAILURE_NOTIFICATION_EVENT_TYPE,
      title: "Turn failed",
      body: `${sessionLabel} stopped with an API error: ${error.replaceAll("_", " ")}.`,
      payload: {
        sessionId,
        sessionLabel,
        provider: session.provider,
        hookEvent: "StopFailure",
        error,
      },
    });
  }
  return Response.json({ success: true });
}

function maybeCreateStopNotification(
  ctx: HookContext,
  sessionId: string,
  sourceEventId: number,
  data: Record<string, any>
): void {
  const session = ctx.db.getSession(sessionId);
  if (!session) {
    return;
  }

  const sessionLabel = getSessionDisplayName(session);
  const body = `${sessionLabel} is ready for your next prompt.`;

  const notificationPayload = {
    sessionId,
    sessionLabel,
    provider: session.provider,
    hookEvent: "Stop",
    reason: typeof data.reason === "string" ? data.reason : null,
  };

  notifySession(ctx, session, {
    sourceEventId,
    eventType: STOP_NOTIFICATION_EVENT_TYPE,
    title: STOP_NOTIFICATION_TITLE,
    body,
    payload: notificationPayload,
  });
}

function maybeCreatePromptNotification(
  ctx: HookContext,
  sessionId: string,
  sourceEventId: number,
  data: Record<string, any>
): void {
  const prompt = claudePrompt(data);
  if (!prompt) return;

  const session = ctx.db.getSession(sessionId);
  if (!session) {
    return;
  }

  const sessionLabel = getSessionDisplayName(session);
  const providerLabel = isProviderId(session.provider)
    ? getProviderDefinition(session.provider).label
    : "this session";
  const notificationPayload = {
    sessionId,
    sessionLabel,
    provider: session.provider,
    hookEvent: "Notification",
    notificationType: prompt,
    message: typeof data.message === "string" ? data.message : null,
  };

  if (prompt === "permission_prompt") {
    notifySession(ctx, session, {
      sourceEventId,
      eventType: PERMISSION_NOTIFICATION_EVENT_TYPE,
      title: PERMISSION_NOTIFICATION_TITLE,
      body: `${sessionLabel} is waiting for permission approval in ${providerLabel}.`,
      payload: notificationPayload,
    });
    return;
  }

  notifySession(ctx, session, {
    sourceEventId,
    eventType: INPUT_REQUIRED_NOTIFICATION_EVENT_TYPE,
    title: INPUT_REQUIRED_NOTIFICATION_TITLE,
    body: `${sessionLabel} is waiting for your input in ${providerLabel}.`,
    payload: notificationPayload,
  });
}

function toPermissionDecision(
  action: "allow" | "deny" | "ask",
  message?: string
): PermissionDecision {
  const decision: PermissionDecision = {
    decision: action,
    allow: action === "allow", // Backward compatibility for older consumers
  };

  if (message) {
    decision.message = message;
    if (action === "deny") {
      decision.denialMessage = message;
    }
  }

  return decision;
}
