/**
 * Hooks ingestion endpoint
 *
 * Receives hook events from `codepiper hook-forward` and processes them.
 * Events are stored in database, emitted on event bus, and may trigger session state updates.
 */

import * as crypto from "node:crypto";
import * as path from "node:path";
import type { EventBus, SessionStatus } from "../../../core";
import type { Database, UpdateSessionParams } from "../db/db";
import type { AuditLogger } from "../sessions/auditLogger";
import { claudePrompt, idleDisposition } from "../sessions/claudeWaiting";
import type { PolicyEngine } from "../sessions/policyEngine";
import type { PolicyDecision } from "../sessions/policyTypes";
import type { SessionManager } from "../sessions/sessionManager";
import { isDangerousModeMetadata } from "../sessions/sessionManager";

export interface HookContext {
  db: Database;
  eventBus: EventBus;
  sessionManager?: SessionManager;
  policyEngine?: PolicyEngine;
  auditLogger?: AuditLogger;
  /** Shared daemon secret for authenticating hook requests */
  hookSecret?: string;
}

interface HookEventPayload {
  sessionId: string;
  event: string;
  data: Record<string, any>;
}

interface PermissionDecision {
  decision: "allow" | "deny" | "ask";
  allow: boolean;
  message?: string;
  denialMessage?: string;
}

const VALID_EVENT_TYPES = [
  "SessionStart",
  "Notification",
  "Stop",
  "StopFailure",
  "PermissionRequest",
];
const STOP_NOTIFICATION_EVENT_TYPE = "session.turn_completed";
const STOP_NOTIFICATION_TITLE = "Turn completed";
const FAILURE_NOTIFICATION_EVENT_TYPE = "session.turn_failed";
const PERMISSION_NOTIFICATION_EVENT_TYPE = "session.permission_required";
const PERMISSION_NOTIFICATION_TITLE = "Permission required";
const INPUT_REQUIRED_NOTIFICATION_EVENT_TYPE = "session.input_required";
const INPUT_REQUIRED_NOTIFICATION_TITLE = "Input required";

interface HookSessionNotificationParams {
  eventType: string;
  title: string;
  body: string;
  payload: Record<string, unknown>;
}

const textEncoder = new TextEncoder();

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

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

  if (!(rawBody && typeof rawBody === "object" && !Array.isArray(rawBody))) {
    return Response.json({ error: "Request body must be a JSON object" }, { status: 400 });
  }

  const parsedBody = rawBody as Record<string, unknown>;
  const sessionId = typeof parsedBody.sessionId === "string" ? parsedBody.sessionId : "";
  const event = typeof parsedBody.event === "string" ? parsedBody.event : "";
  const rawData = parsedBody.data;
  const data =
    rawData && typeof rawData === "object" && !Array.isArray(rawData)
      ? (rawData as Record<string, any>)
      : {};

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

  const session = ctx.db.getSession(body.sessionId);
  if (!session) {
    return Response.json({ error: `Session not found: ${body.sessionId}` }, { status: 404 });
  }

  // A provider can deliver its last queued notification after the process exits.
  if (!isLive(session.status) && body.event !== "PermissionRequest") {
    recordAndEmit(ctx, sessionId, event, data);
    return Response.json({ success: true });
  }
  switch (body.event) {
    case "SessionStart":
      return await handleSessionStart(body, ctx);
    case "Notification":
      return handleNotification(body, ctx);
    case "PermissionRequest":
      return await handlePermissionRequest(body, ctx);
    case "Stop":
    case "StopFailure":
      // Claude reports an idle prompt only after Stop, so an earlier wait is over.
      if (session.status === "NEEDS_PERMISSION" || session.status === "NEEDS_INPUT")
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
  payload: unknown
): number {
  const eventId = ctx.db.insertEvent({
    sessionId,
    source: "hook",
    type,
    payload,
  });

  ctx.eventBus.emit("session:event", {
    id: eventId,
    sessionId,
    type,
    source: "hook",
    timestamp: new Date(),
    payload,
  });

  return eventId;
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

async function handleSessionStart(payload: HookEventPayload, ctx: HookContext): Promise<Response> {
  const { sessionId, data } = payload;

  const update: UpdateSessionParams & { status: SessionStatus } = {
    status: "RUNNING",
  };

  if (data.transcript_path) {
    update.transcriptPath = data.transcript_path;
  }

  updateRuntime(ctx, sessionId, update);
  ctx.sessionManager?.captureClaudeConversation(sessionId, data);
  recordAndEmit(ctx, sessionId, "SessionStart", data);

  if (data.transcript_path && ctx.sessionManager?.getSession(sessionId)) {
    try {
      await ctx.sessionManager.setTranscriptPath(
        sessionId,
        data.transcript_path,
        ctx.db,
        ctx.eventBus
      );
    } catch (error) {
      console.error(`Failed to start transcript tailer for session ${sessionId}:`, error);
    }
  }

  return Response.json({ success: true });
}

function handleNotification(payload: HookEventPayload, ctx: HookContext): Response {
  const { sessionId, data } = payload;

  const prompt = claudePrompt(data);
  const idle =
    prompt === "idle_prompt" ? idleDisposition(ctx.db, sessionId, data.prompt_id) : undefined;
  if (idle === "stale") return Response.json({ success: true });
  if (prompt) {
    if (prompt === "permission_prompt") waitForPermission(ctx, sessionId, false);
    else updateRuntime(ctx, sessionId, { status: "NEEDS_INPUT" });
  }

  const sourceEventId = recordAndEmit(ctx, sessionId, "Notification", data);
  if (idle !== "alerted") maybeCreatePromptNotification(ctx, sessionId, sourceEventId, data);
  return Response.json({ success: true });
}

async function handlePermissionRequest(
  { sessionId, data }: HookEventPayload,
  ctx: HookContext
): Promise<Response> {
  const session = ctx.db.getSession(sessionId);
  const tool = typeof data.tool_name === "string" ? data.tool_name : "unknown";
  const args = isObjectRecord(data.tool_input) ? data.tool_input : {};

  let policyDecision: PolicyDecision;
  if (isDangerousModeMetadata(session?.metadata)) {
    policyDecision = {
      action: "allow",
      reason: "Dangerous mode bypassed CodePiper policy checks",
    };
  } else if (ctx.policyEngine) {
    policyDecision = await ctx.policyEngine.evaluate(
      { sessionId, tool, args, cwd: session?.cwd ?? "/" },
      ctx.db.getEffectivePolicies(sessionId)
    );
  } else {
    policyDecision = { action: "ask" };
  }

  // hook-forward gives this decision to Claude. Never answer by typing into the terminal:
  // each prompt has its own options, and "2" can mean "always allow".
  const decision = toPermissionDecision(policyDecision.action, policyDecision.reason);
  // Claude opens its question now and sends the matching Notification only seconds later.
  if (decision.decision === "ask" && session && isLive(session.status))
    waitForPermission(ctx, sessionId, true);
  const eventId = recordAndEmit(ctx, sessionId, "PermissionRequest", {
    ...data,
    decision,
    policyAction: policyDecision.action,
  });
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
    const sessionLabel = getSessionLabel(session);
    const error = typeof data.error === "string" ? data.error : "unknown";
    maybeCreateSessionNotification(ctx, session, sourceEventId, {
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

  const sessionLabel = getSessionLabel(session);
  const body = `${sessionLabel} is ready for your next prompt.`;

  const notificationPayload = {
    sessionId,
    sessionLabel,
    provider: session.provider,
    hookEvent: "Stop",
    reason: typeof data.reason === "string" ? data.reason : null,
  };

  maybeCreateSessionNotification(ctx, session, sourceEventId, {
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

  const sessionLabel = getSessionLabel(session);
  const providerLabel = getProviderLabel(session.provider);
  const notificationPayload = {
    sessionId,
    sessionLabel,
    provider: session.provider,
    hookEvent: "Notification",
    notificationType: prompt,
    message: typeof data.message === "string" ? data.message : null,
  };

  if (prompt === "permission_prompt") {
    maybeCreateSessionNotification(ctx, session, sourceEventId, {
      eventType: PERMISSION_NOTIFICATION_EVENT_TYPE,
      title: PERMISSION_NOTIFICATION_TITLE,
      body: `${sessionLabel} is waiting for permission approval in ${providerLabel}.`,
      payload: notificationPayload,
    });
    return;
  }

  maybeCreateSessionNotification(ctx, session, sourceEventId, {
    eventType: INPUT_REQUIRED_NOTIFICATION_EVENT_TYPE,
    title: INPUT_REQUIRED_NOTIFICATION_TITLE,
    body: `${sessionLabel} is waiting for your input in ${providerLabel}.`,
    payload: notificationPayload,
  });
}

function maybeCreateSessionNotification(
  ctx: HookContext,
  session: { id: string; provider: string },
  sourceEventId: number,
  params: HookSessionNotificationParams
): void {
  const settings = ctx.db.getDaemonSettings();
  if (!settings.notificationsEnabled) {
    return;
  }

  const sessionPrefs = ctx.db.getSessionNotificationPrefs(session.id);
  if (sessionPrefs.enabled === false) {
    return;
  }

  const explicitEnabled = settings.notificationEventDefaults[params.eventType];
  const eventEnabled = explicitEnabled !== undefined ? explicitEnabled : true;
  if (!eventEnabled) {
    return;
  }

  const notification = ctx.db.insertSessionNotificationWithStatus({
    sessionId: session.id,
    provider: session.provider,
    eventType: params.eventType,
    sourceEventId,
    title: params.title,
    body: params.body,
    payload: params.payload,
  });

  if (!notification.inserted) {
    return;
  }

  const createdAt = new Date();
  ctx.eventBus.emit("notification:created", {
    id: notification.id,
    sessionId: session.id,
    provider: session.provider,
    eventType: params.eventType,
    sourceEventId,
    title: params.title,
    body: params.body,
    payload: params.payload,
    createdAt,
    readAt: null,
    readSource: null,
  });

  ctx.eventBus.emit("notification:counts_updated", ctx.db.getSessionNotificationCounts());
}

function getSessionCustomName(metadata: unknown): string | null {
  if (!isObjectRecord(metadata)) {
    return null;
  }

  const ui = metadata.ui;
  if (!(isObjectRecord(ui) && typeof ui.customName === "string")) {
    return null;
  }

  const trimmed = ui.customName.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function getSessionLabel(session: {
  id: string;
  cwd: string;
  metadata?: Record<string, unknown>;
}): string {
  const customName = getSessionCustomName(session.metadata);
  if (customName) {
    return customName;
  }

  const directoryName = path.basename(session.cwd).trim();
  if (directoryName && directoryName !== "." && directoryName !== "/") {
    return directoryName;
  }
  return `session ${session.id.slice(0, 8)}`;
}

function getProviderLabel(provider: string): string {
  if (provider === "claude-code") {
    return "Claude Code";
  }
  if (provider === "codex") {
    return "Codex";
  }
  return "this session";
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
