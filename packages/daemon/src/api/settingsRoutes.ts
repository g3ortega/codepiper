import { type DaemonTerminalFeatureSettings, isRecord } from "../../../core";
import type { RouteContext } from "./routes";
import { jsonError, parseJsonBody } from "./routeUtils";
import { hasControlCharacters } from "./validation";

const MAX_NOTIFICATION_MAP_ENTRIES = 128;
const MAX_NOTIFICATION_MAP_KEY_LENGTH = 128;
const MAX_NOTIFICATION_SOUND_VALUE_BYTES = 700_000;
const MAX_NOTIFICATION_SOUND_MAP_TOTAL_BYTES = 900_000;
const utf8Encoder = new TextEncoder();

function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

function mapKeyError(field: string, key: string): string | undefined {
  if (key.length === 0) return `${field} keys must not be empty`;
  if (key.length > MAX_NOTIFICATION_MAP_KEY_LENGTH) {
    return `${field} keys must be at most ${MAX_NOTIFICATION_MAP_KEY_LENGTH} characters`;
  }
  if (key.trim() !== key) return `${field} keys must not have leading or trailing whitespace`;
  if (hasControlCharacters(key)) return `${field} keys must not contain control characters`;
}

/** Copies a map after checking it, or returns what is wrong with it. */
function readMap<T extends boolean | string>(
  field: string,
  type: "boolean" | "string",
  value: Record<string, unknown>,
  valueError?: (entry: T) => string | undefined
): Record<string, T> | string {
  const entries = Object.entries(value);
  if (entries.length > MAX_NOTIFICATION_MAP_ENTRIES) {
    return `${field} must contain at most ${MAX_NOTIFICATION_MAP_ENTRIES} entries`;
  }

  const normalized: Record<string, T> = {};
  for (const [key, entry] of entries) {
    const keyError = mapKeyError(field, key);
    if (keyError) return keyError;
    if (typeof entry !== type) return `${field} must be an object with ${type} values`;
    const error = valueError?.(entry as T);
    if (error) return error;
    normalized[key] = entry as T;
  }
  return normalized;
}

function readNotificationSoundMap(value: Record<string, unknown>) {
  let totalBytes = 0;
  return readMap<string>("notificationSoundMap", "string", value, (entry) => {
    const bytes = utf8ByteLength(entry);
    if (bytes === 0) return "notificationSoundMap values must not be empty";
    if (bytes > MAX_NOTIFICATION_SOUND_VALUE_BYTES) {
      return `notificationSoundMap values must be at most ${MAX_NOTIFICATION_SOUND_VALUE_BYTES} bytes`;
    }
    totalBytes += bytes;
    if (totalBytes > MAX_NOTIFICATION_SOUND_MAP_TOTAL_BYTES) {
      return `notificationSoundMap total payload must be at most ${MAX_NOTIFICATION_SOUND_MAP_TOTAL_BYTES} bytes`;
    }
  });
}

function parseCanaryPercent(
  value: unknown,
  key: string
): { ok: true; value: number } | { ok: false; error: string } {
  if (!(typeof value === "number" && Number.isFinite(value))) {
    return { ok: false, error: `${key} must be a number` };
  }

  const rounded = Math.round(value);
  if (rounded < 0 || rounded > 100) {
    return { ok: false, error: `${key} must be between 0 and 100` };
  }
  return { ok: true, value: rounded };
}

/**
 * GET /settings/daemon - Get daemon settings
 */
export async function handleGetDaemonSettings(_req: Request, ctx: RouteContext): Promise<Response> {
  const settings = ctx.db.getDaemonSettings();
  return Response.json({ settings });
}

/**
 * PUT /settings/daemon - Update daemon settings
 */
export async function handleUpdateDaemonSettings(
  req: Request,
  ctx: RouteContext
): Promise<Response> {
  const body = await parseJsonBody(req);
  if (body instanceof Response) return body;

  if (body.preserveSessions !== undefined && typeof body.preserveSessions !== "boolean") {
    return Response.json({ error: "preserveSessions must be a boolean" }, { status: 400 });
  }

  if (
    body.defaultPolicyAction !== undefined &&
    body.defaultPolicyAction !== "ask" &&
    body.defaultPolicyAction !== "deny"
  ) {
    return Response.json({ error: 'defaultPolicyAction must be "ask" or "deny"' }, { status: 400 });
  }

  for (const key of [
    "forwardSshAuthSock",
    "codexHostAccessProfileEnabled",
    "notificationsEnabled",
    "systemNotificationsEnabled",
    "notificationSoundsEnabled",
  ]) {
    if (body[key] !== undefined && typeof body[key] !== "boolean") {
      return jsonError(400, `${key} must be a boolean`);
    }
  }

  if (body.notificationEventDefaults !== undefined && !isRecord(body.notificationEventDefaults)) {
    return Response.json(
      { error: "notificationEventDefaults must be an object with boolean values" },
      { status: 400 }
    );
  }

  if (body.notificationSoundMap !== undefined && !isRecord(body.notificationSoundMap)) {
    return Response.json(
      { error: "notificationSoundMap must be an object with string values" },
      { status: 400 }
    );
  }

  const notificationEventDefaults =
    body.notificationEventDefaults &&
    readMap<boolean>("notificationEventDefaults", "boolean", body.notificationEventDefaults);
  if (typeof notificationEventDefaults === "string") {
    return jsonError(400, notificationEventDefaults);
  }

  const notificationSoundMap =
    body.notificationSoundMap && readNotificationSoundMap(body.notificationSoundMap);
  if (typeof notificationSoundMap === "string") return jsonError(400, notificationSoundMap);

  const terminalFeaturesPatch: Record<string, unknown> = {};
  if (body.terminalFeatures !== undefined) {
    if (!isRecord(body.terminalFeatures)) {
      return Response.json({ error: "terminalFeatures must be an object" }, { status: 400 });
    }

    const { terminalFeatures } = body;
    const booleanFeatureKeys = [
      "wsPtyPasteEnabled",
      "latencyProbesEnabled",
      "diagnosticsPanelEnabled",
    ] as const;
    for (const key of booleanFeatureKeys) {
      if (terminalFeatures[key] !== undefined && typeof terminalFeatures[key] !== "boolean") {
        return Response.json({ error: `${key} must be a boolean` }, { status: 400 });
      }
      if (terminalFeatures[key] !== undefined) {
        terminalFeaturesPatch[key] = terminalFeatures[key];
      }
    }

    const canaryKeys = [
      "wsPtyPasteCanaryPercent",
      "latencyProbesCanaryPercent",
      "diagnosticsPanelCanaryPercent",
    ] as const;
    for (const key of canaryKeys) {
      if (terminalFeatures[key] === undefined) {
        continue;
      }
      const parsed = parseCanaryPercent(terminalFeatures[key], key);
      if (!parsed.ok) {
        return Response.json({ error: parsed.error }, { status: 400 });
      }
      terminalFeaturesPatch[key] = parsed.value;
    }
  }

  ctx.db.updateDaemonSettings({
    preserveSessions: body.preserveSessions,
    defaultPolicyAction: body.defaultPolicyAction,
    forwardSshAuthSock: body.forwardSshAuthSock,
    codexHostAccessProfileEnabled: body.codexHostAccessProfileEnabled,
    notificationsEnabled: body.notificationsEnabled,
    systemNotificationsEnabled: body.systemNotificationsEnabled,
    notificationSoundsEnabled: body.notificationSoundsEnabled,
    notificationEventDefaults,
    notificationSoundMap,
    terminalFeatures: terminalFeaturesPatch as Partial<DaemonTerminalFeatureSettings>,
  });

  // Update live policy engine if default action changed
  if (body.defaultPolicyAction !== undefined) {
    ctx.policyEngine.setDefaultAction(body.defaultPolicyAction);
  }

  const settings = ctx.db.getDaemonSettings();
  return Response.json({ settings });
}

/**
 * POST /settings/daemon/restart - Restart daemon process
 */
export async function handleRestartDaemon(_req: Request, ctx: RouteContext): Promise<Response> {
  if (!ctx.restartDaemon) {
    return Response.json(
      { error: "Daemon restart is not available in this runtime" },
      { status: 501 }
    );
  }

  const preserveSessions = ctx.db.getDaemonSettings().preserveSessions;
  try {
    // Intentionally fire-and-forget so we can acknowledge before process teardown.
    void Promise.resolve(ctx.restartDaemon()).catch((error) => {
      console.error("Failed to restart daemon:", error);
    });
    return Response.json(
      {
        restarting: true,
        preserveSessions,
        message: preserveSessions
          ? "Daemon restart scheduled. Active sessions will be preserved."
          : "Daemon restart scheduled. Active sessions will be stopped.",
      },
      { status: 202 }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to schedule daemon restart";
    return Response.json({ error: message }, { status: 500 });
  }
}
