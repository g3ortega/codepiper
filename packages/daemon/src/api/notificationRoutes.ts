import { isRecord } from "../../../core";
import type {
  ListSessionNotificationsOptions,
  PushSubscriptionRecord,
  UpsertPushSubscriptionParams,
} from "../db/db";
import type { PushRuntimeStatus } from "../notifications/pushNotifier";
import type { RouteContext } from "./routes";
import { jsonError, parseJsonBody } from "./routeUtils";

const MAX_NOTIFICATION_LIMIT = 200;
const MAX_PUSH_ENDPOINT_LENGTH = 2048;
const MAX_PUSH_KEY_LENGTH = 512;
const MAX_PUSH_TEST_TITLE_LENGTH = 120;
const MAX_PUSH_TEST_BODY_LENGTH = 500;
const MAX_PUSH_TEST_SESSION_ID_LENGTH = 120;
const MAX_NOTIFICATION_READ_SOURCE_LENGTH = 64;

const LOOPBACK_PUSH_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function parseBooleanQuery(raw: string | null, fieldName: string): boolean | undefined | Response {
  if (raw === null) return;
  if (raw === "true") return true;
  if (raw === "false") return false;
  return jsonError(400, `${fieldName} must be "true" or "false"`);
}

function parsePositiveIntegerQuery(
  raw: string | null,
  fieldName: string,
  max?: number
): number | undefined | Response {
  if (raw === null) return;

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return jsonError(400, `${fieldName} must be a positive integer`);
  }
  if (max !== undefined && parsed > max) {
    return jsonError(400, `${fieldName} must be <= ${max}`);
  }
  return parsed;
}

/** Clients can leave the body out. */
async function parseOptionalBody(req: Request): Promise<Record<string, unknown> | Response> {
  return req.headers.get("content-length") || req.headers.get("content-type")
    ? parseJsonBody<Record<string, unknown>>(req)
    : {};
}

function parseOptionalText(value: unknown, field: string, max: number) {
  if (value === undefined) return;
  if (typeof value !== "string") return jsonError(400, `${field} must be a string`);
  const text = value.trim();
  if (text.length > max) return jsonError(400, `${field} must be <= ${max} characters`);
  return text || undefined;
}

function parseReadSource(value: unknown, fallback: string) {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || value.trim() === "") {
    return jsonError(400, "readSource must be a non-empty string");
  }
  const source = value.trim();
  if (source.length > MAX_NOTIFICATION_READ_SOURCE_LENGTH) {
    return jsonError(
      400,
      `readSource must be <= ${MAX_NOTIFICATION_READ_SOURCE_LENGTH} characters`
    );
  }
  return source;
}

/** Leaves out the keys of the browser. */
function publicSubscription({
  endpoint,
  expirationTime,
  createdAt,
  updatedAt,
}: PushSubscriptionRecord) {
  return { endpoint, expirationTime, createdAt, updatedAt };
}

function validateSessionExists(ctx: RouteContext, sessionId: string): Response | null {
  const session = ctx.db.getSession(sessionId);
  if (!session) {
    return jsonError(404, `Session not found: ${sessionId}`);
  }
  return null;
}

function normalizePushEndpoint(endpoint: string): string | Response {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return jsonError(400, "endpoint must be a valid URL");
  }

  if (parsed.username || parsed.password) {
    return jsonError(400, "endpoint must not include username or password");
  }

  const protocol = parsed.protocol.toLowerCase();
  const hostname = parsed.hostname.toLowerCase();
  const isLoopbackHttp = protocol === "http:" && LOOPBACK_PUSH_HOSTS.has(hostname);
  if (!(protocol === "https:" || isLoopbackHttp)) {
    return jsonError(400, "endpoint must use https (http is allowed only for localhost)");
  }

  return parsed.toString();
}

function getFallbackPushStatus(): PushRuntimeStatus {
  return {
    enabled: false,
    configured: false,
    reasons: ["not_available"],
    publicKey: null,
  };
}

function parsePushSubscriptionInput(value: unknown): UpsertPushSubscriptionParams | Response {
  if (!isRecord(value)) {
    return jsonError(400, "Push subscription payload must be an object");
  }

  const endpointRaw = value.endpoint;
  if (typeof endpointRaw !== "string" || endpointRaw.trim() === "") {
    return jsonError(400, "endpoint must be a non-empty string");
  }
  const trimmed = endpointRaw.trim();
  if (trimmed.length > MAX_PUSH_ENDPOINT_LENGTH) {
    return jsonError(400, `endpoint must be at most ${MAX_PUSH_ENDPOINT_LENGTH} characters`);
  }
  const endpoint = normalizePushEndpoint(trimmed);
  if (endpoint instanceof Response) return endpoint;

  const keysRaw = value.keys;
  if (!isRecord(keysRaw)) {
    return jsonError(400, "keys must be an object");
  }

  const p256dhRaw = keysRaw.p256dh;
  const authRaw = keysRaw.auth;
  if (typeof p256dhRaw !== "string" || p256dhRaw.trim() === "") {
    return jsonError(400, "keys.p256dh must be a non-empty string");
  }
  if (typeof authRaw !== "string" || authRaw.trim() === "") {
    return jsonError(400, "keys.auth must be a non-empty string");
  }
  const p256dh = p256dhRaw.trim();
  const auth = authRaw.trim();
  if (p256dh.length > MAX_PUSH_KEY_LENGTH || auth.length > MAX_PUSH_KEY_LENGTH) {
    return jsonError(400, `push keys must be at most ${MAX_PUSH_KEY_LENGTH} characters`);
  }

  let expirationTime: number | null = null;
  if (value.expirationTime !== undefined && value.expirationTime !== null) {
    if (!(typeof value.expirationTime === "number" && Number.isFinite(value.expirationTime))) {
      return jsonError(400, "expirationTime must be a number or null");
    }
    if (value.expirationTime < 0) {
      return jsonError(400, "expirationTime must be greater than or equal to 0");
    }
    expirationTime = Math.floor(value.expirationTime);
  }

  return { endpoint, keys: { p256dh, auth }, expirationTime };
}

/**
 * GET /notifications - List notifications
 */
export async function handleListNotifications(req: Request, ctx: RouteContext): Promise<Response> {
  const url = new URL(req.url);
  const sessionId = url.searchParams.get("sessionId");
  const eventType = url.searchParams.get("eventType");

  const unreadOnly = parseBooleanQuery(url.searchParams.get("unreadOnly"), "unreadOnly");
  if (unreadOnly instanceof Response) return unreadOnly;

  const before = parsePositiveIntegerQuery(url.searchParams.get("before"), "before");
  if (before instanceof Response) return before;

  const limit = parsePositiveIntegerQuery(
    url.searchParams.get("limit"),
    "limit",
    MAX_NOTIFICATION_LIMIT
  );
  if (limit instanceof Response) return limit;

  if (sessionId) {
    const sessionValidation = validateSessionExists(ctx, sessionId);
    if (sessionValidation) {
      return sessionValidation;
    }
  }

  const options: ListSessionNotificationsOptions = {
    sessionId: sessionId ?? undefined,
    eventType: eventType ?? undefined,
    unreadOnly,
    before,
    limit,
  };

  const notifications = ctx.db.listSessionNotifications(options);
  return Response.json({ notifications });
}

/**
 * GET /notifications/counts - Global + per-session unread counts
 */
export async function handleGetNotificationCounts(
  _req: Request,
  ctx: RouteContext
): Promise<Response> {
  const counts = ctx.db.getSessionNotificationCounts();
  return Response.json({ counts });
}

/**
 * GET /notifications/push/status - Daemon push runtime status
 */
export async function handleGetPushStatus(_req: Request, ctx: RouteContext): Promise<Response> {
  const status = ctx.pushNotifier?.getStatus() ?? getFallbackPushStatus();
  return Response.json({ status });
}

/**
 * POST /notifications/push/test - trigger a test push notification
 */
export async function handleSendTestPushNotification(
  req: Request,
  ctx: RouteContext
): Promise<Response> {
  if (!ctx.pushNotifier) {
    return jsonError(503, "Push notifier is unavailable");
  }

  const input = await parseOptionalBody(req);
  if (input instanceof Response) return input;

  const title = parseOptionalText(input.title, "title", MAX_PUSH_TEST_TITLE_LENGTH);
  if (title instanceof Response) return title;
  const body = parseOptionalText(input.body, "body", MAX_PUSH_TEST_BODY_LENGTH);
  if (body instanceof Response) return body;
  const sessionId = parseOptionalText(
    input.sessionId,
    "sessionId",
    MAX_PUSH_TEST_SESSION_ID_LENGTH
  );
  if (sessionId instanceof Response) return sessionId;

  const result = await ctx.pushNotifier.sendTestNotification({ title, body, sessionId });
  return Response.json({ result });
}

/**
 * POST /notifications/:id/read - Mark one notification as read
 */
export async function handleMarkNotificationRead(
  req: Request,
  ctx: RouteContext,
  notificationIdRaw: string
): Promise<Response> {
  const notificationId = Number(notificationIdRaw);
  if (!Number.isInteger(notificationId) || notificationId <= 0) {
    return jsonError(400, "notificationId must be a positive integer");
  }

  const body = await parseOptionalBody(req);
  if (body instanceof Response) return body;
  const readSource = parseReadSource(body.readSource, "click");
  if (readSource instanceof Response) return readSource;

  const readAt = new Date();
  const changed = ctx.db.markSessionNotificationRead(notificationId, readSource, readAt);
  if (changed) {
    ctx.eventBus.emit("notification:read", {
      id: notificationId,
      readAt,
      readSource,
    });
    ctx.eventBus.emit("notification:counts_updated", ctx.db.getSessionNotificationCounts());
  }

  return Response.json({ success: true, changed });
}

/**
 * POST /notifications/read - Mark notifications as read in bulk
 */
export async function handleMarkNotificationsRead(
  req: Request,
  ctx: RouteContext
): Promise<Response> {
  const body = await parseOptionalBody(req);
  if (body instanceof Response) return body;

  let sessionId: string | undefined;
  if (body.sessionId !== undefined) {
    if (typeof body.sessionId !== "string" || body.sessionId.trim() === "") {
      return jsonError(400, "sessionId must be a non-empty string");
    }
    sessionId = body.sessionId.trim();
    const sessionValidation = validateSessionExists(ctx, sessionId);
    if (sessionValidation) {
      return sessionValidation;
    }
  }

  const readSource = parseReadSource(body.readSource, "bulk");
  if (readSource instanceof Response) return readSource;

  const readAt = new Date();
  const updated = ctx.db.markSessionNotificationsRead({
    sessionId,
    readSource,
    readAt,
  });
  if (updated > 0) {
    ctx.eventBus.emit("notification:read", {
      id: null,
      readAt,
      readSource,
      sessionId: sessionId ?? null,
      bulk: true,
      updated,
    });
    ctx.eventBus.emit("notification:counts_updated", ctx.db.getSessionNotificationCounts());
  }

  return Response.json({ success: true, updated });
}

/**
 * GET /sessions/:id/notifications/prefs - Get session notification preference
 */
export async function handleGetSessionNotificationPrefs(
  _req: Request,
  ctx: RouteContext,
  sessionId: string
): Promise<Response> {
  const sessionValidation = validateSessionExists(ctx, sessionId);
  if (sessionValidation) {
    return sessionValidation;
  }

  const prefs = ctx.db.getSessionNotificationPrefs(sessionId);
  return Response.json({ prefs });
}

/**
 * PUT /sessions/:id/notifications/prefs - Upsert session notification preference
 */
export async function handleUpdateSessionNotificationPrefs(
  req: Request,
  ctx: RouteContext,
  sessionId: string
): Promise<Response> {
  const sessionValidation = validateSessionExists(ctx, sessionId);
  if (sessionValidation) {
    return sessionValidation;
  }

  const body = await parseJsonBody<{ enabled?: unknown }>(req);
  if (body instanceof Response) return body;

  if (body.enabled === undefined) {
    return jsonError(400, "Missing required field: enabled");
  }
  if (!(body.enabled === null || typeof body.enabled === "boolean")) {
    return jsonError(400, "enabled must be a boolean or null");
  }

  const prefs = ctx.db.setSessionNotificationPrefs(sessionId, body.enabled);
  return Response.json({ prefs });
}

/**
 * GET /notifications/push/subscriptions - list stored push subscriptions
 */
export async function handleListPushSubscriptions(
  _req: Request,
  ctx: RouteContext
): Promise<Response> {
  const subscriptions = ctx.db.listPushSubscriptions().map(publicSubscription);
  return Response.json({ subscriptions });
}

/**
 * PUT /notifications/push/subscriptions - upsert push subscription
 */
export async function handleUpsertPushSubscription(
  req: Request,
  ctx: RouteContext
): Promise<Response> {
  const body = await parseJsonBody<unknown>(req);
  if (body instanceof Response) return body;
  const input = parsePushSubscriptionInput(body);
  if (input instanceof Response) return input;

  const stored = ctx.db.upsertPushSubscription(input);
  return Response.json({ subscription: publicSubscription(stored) });
}

/**
 * DELETE /notifications/push/subscriptions - delete push subscription by endpoint
 */
export async function handleDeletePushSubscription(
  req: Request,
  ctx: RouteContext
): Promise<Response> {
  const body = await parseJsonBody<{ endpoint?: unknown }>(req);
  if (body instanceof Response) return body;

  if (typeof body.endpoint !== "string" || body.endpoint.trim() === "") {
    return jsonError(400, "endpoint must be a non-empty string");
  }

  const deleted = ctx.db.deletePushSubscription(body.endpoint.trim());
  return Response.json({ success: true, deleted });
}
