/**
 * Daemon API server using Bun with Unix socket support
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Server, ServerWebSocket } from "bun";
import type { EventBus } from "../../../core";
import { ApiRateLimiter } from "../auth/apiRateLimiter";
import {
  addSecurityHeaders,
  extractAndHashOnboardingToken,
  extractAndHashToken,
  getClientIp,
  isPublicRoute,
  MAX_IMAGE_BODY_SIZE,
} from "../auth/authMiddleware";
import type { AuthService } from "../auth/authService";
import type { RateLimiter } from "../auth/rateLimiter";
import { positiveIntEnv } from "../config/env";
import type { Database } from "../db/db";
import { PushNotifier, type PushNotifierOptions } from "../notifications/pushNotifier";
import { PolicyEngine } from "../sessions/policyEngine";
import type { SessionManager } from "../sessions/sessionManager";
import * as analyticsRoutes from "./analyticsRoutes";
import * as authRoutes from "./authRoutes";
import { enforceRequestBodyLimit } from "./bodyLimit";
import { dashboardAsset } from "./dashboardAssets";
import * as envSetRoutes from "./envSetRoutes";
import { handleExportSession } from "./exportRoutes";
import * as gitRoutes from "./gitRoutes";
import { handleGetEvents, handleHistory } from "./historyRoutes";
import { handleHookEvent } from "./hooks";
import { enforceInputPolicyPreflight } from "./inputPolicy";
import * as modelRoutes from "./modelRoutes";
import * as notificationRoutes from "./notificationRoutes";
import * as parallelRoutes from "./parallelRoutes";
import * as policyRoutes from "./policyRoutes";
import * as policySetRoutes from "./policySetRoutes";
import * as routes from "./routes";
import { handleGetSessionLaunch } from "./sessionLaunchRoutes";
import { handleUpdateSessionKeep, handleUpdateSessionTags } from "./sessionLibraryRoutes";
import * as settingsRoutes from "./settingsRoutes";
import * as terminalRoutes from "./terminalRoutes";
import * as validationRoutes from "./validationRoutes";
import * as workflowRoutes from "./workflowRoutes";
import * as workspaceRoutes from "./workspaceRoutes";
import { MAX_WS_MESSAGE_BYTES, parseWsMessage, WebSocketManager } from "./ws";

const LOCALHOST_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1"]);
const DEFAULT_API_RATE_LIMIT_MAX = 300;
const DEFAULT_API_RATE_LIMIT_WINDOW_MS = 10_000;
const STATE_CHANGING_HTTP_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const WS_UPGRADE_DATA: unknown = null;

function isMfaOnboardingRoute(apiPath: string): boolean {
  return apiPath === "/auth/mfa/setup" || apiPath === "/auth/mfa/verify";
}

/**
 * Extract hostname from a string that may be a bare hostname or a full URL.
 * Falls back to treating the input as a bare hostname if URL parsing fails.
 */
function parseHostname(entry: string): string {
  try {
    const url = new URL(entry.includes("://") ? entry : `https://${entry}`);
    return url.hostname;
  } catch {
    return entry;
  }
}

/**
 * Allowed origin hostnames parsed from CODEPIPER_ALLOWED_ORIGINS env var.
 * Accepts comma-separated hostnames or origins (e.g. "myapp.example.com,other.dev"
 * or "https://myapp.example.com").
 */
const allowedOrigins: Set<string> = new Set(
  (process.env.CODEPIPER_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map(parseHostname)
);

/**
 * Check whether a hostname is allowed (localhost or in CODEPIPER_ALLOWED_ORIGINS).
 */
function isAllowedOriginHostname(hostname: string): boolean {
  return LOCALHOST_HOSTNAMES.has(hostname) || allowedOrigins.has(hostname);
}

/**
 * Validate that the Origin header (if present) is from an allowed host.
 * Returns a 403 Response if the origin is rejected, null if valid.
 * Prevents Cross-Site WebSocket Hijacking (CSWSH).
 */
function rejectNonLocalOrigin(req: Request): Response | null {
  const origin = req.headers.get("Origin");
  if (!origin) return null;

  try {
    const originUrl = new URL(origin);
    if (isAllowedOriginHostname(originUrl.hostname)) {
      return null;
    }
    return Response.json({ error: "Origin not allowed" }, { status: 403 });
  } catch {
    return Response.json({ error: "Invalid Origin header" }, { status: 403 });
  }
}

/**
 * Validate browser-originated state-changing API requests to mitigate CSRF.
 *
 * Rules:
 * - Safe methods (GET/HEAD/OPTIONS) are exempt.
 * - Requests without Origin/Referer are treated as non-browser clients and allowed.
 * - If Origin/Referer is present, it must match the request origin OR be explicitly allowed via
 *   CODEPIPER_ALLOWED_ORIGINS.
 */
function rejectCrossSiteApiRequest(req: Request): Response | null {
  if (!STATE_CHANGING_HTTP_METHODS.has(req.method.toUpperCase())) {
    return null;
  }

  const originHeader = req.headers.get("Origin");
  const refererHeader = req.headers.get("Referer");
  const source = originHeader ?? refererHeader;
  if (!source) {
    return null;
  }

  let sourceUrl: URL;
  try {
    sourceUrl = new URL(source);
  } catch {
    return Response.json({ error: "Invalid Origin/Referer header" }, { status: 403 });
  }

  const targetUrl = new URL(req.url);
  if (sourceUrl.origin === targetUrl.origin) {
    return null;
  }

  // Explicit allowlist for deployments serving UI from a distinct trusted origin.
  if (allowedOrigins.has(sourceUrl.hostname)) {
    return null;
  }

  return Response.json({ error: "Cross-site request blocked" }, { status: 403 });
}

function cleanupSocketFile(socketPath: string): void {
  try {
    if (fs.existsSync(socketPath)) {
      fs.unlinkSync(socketPath);
    }
  } catch (err) {
    console.warn(`[server] Failed to clean up socket file ${socketPath}:`, err);
  }
}

/**
 * Verify that a resolved path is contained within a base directory.
 * Prevents path traversal via sibling-prefix tricks (e.g. /web-malicious vs /web).
 */
export function isPathWithinBaseDir(baseDir: string, targetPath: string): boolean {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  const relative = path.relative(resolvedBase, resolvedTarget);
  return relative === "" || !(relative.startsWith("..") || path.isAbsolute(relative));
}

function resolveRealPath(filePath: string): string | null {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return null;
  }
}

/**
 * Resolve symlinks and verify that the canonical target still lives under baseDir.
 * Prevents serving files via symlink escape from an otherwise contained lexical path.
 */
export function isRealPathWithinBaseDir(baseDir: string, targetPath: string): boolean {
  const realBase = resolveRealPath(baseDir);
  const realTarget = resolveRealPath(targetPath);
  if (!(realBase && realTarget)) {
    return false;
  }
  return isPathWithinBaseDir(realBase, realTarget);
}

export interface DaemonServer {
  stop(): Promise<void>;
  hasPendingRequests(): boolean;
  wsManager: WebSocketManager;
  wsPort: number;
  httpPort: number;
  eventBus: EventBus<Record<string, any>>;
  db: Database;
}

// Worktree creation can legitimately take up to two minutes, and Claude some seconds to end a
// background job. Apply the extended idle window to the original Bun request, before the HTTP rewrite.
function allowLaunchTime(server: Server<unknown>, request: Request, path: string) {
  if (
    request.method === "POST" &&
    /^\/(?:parallel|sessions(?:\/[^/]+\/(?:resume|stop|kill))?)$/.test(path)
  ) {
    server.timeout(request, 135);
  }
}

type Route = [
  method: string,
  pattern: RegExp,
  handler: (
    req: Request,
    ctx: routes.RouteContext,
    ...params: string[]
  ) => Promise<Response> | Response,
];

/**
 * Create and start the daemon API server
 */
export async function createServer(
  socketPath: string,
  sessionManager: SessionManager,
  db: Database,
  eventBus: EventBus<Record<string, any>>,
  options?: {
    webDir?: string;
    httpPort?: number;
    authService?: AuthService;
    rateLimiter?: RateLimiter;
    onRestartRequested?: () => Promise<void> | void;
    pushNotifier?: PushNotifier;
    pushNotifierOptions?: PushNotifierOptions;
  }
): Promise<DaemonServer> {
  const isTestMode = process.env.NODE_ENV === "test" || process.env.BUN_TEST === "1";
  const daemonSettings = db.getDaemonSettings();

  // Check if socket already exists
  if (fs.existsSync(socketPath)) {
    throw new Error(`Socket already exists: ${socketPath}`);
  }

  // Create policy engine with default action from daemon settings
  const policyEngine = new PolicyEngine({
    defaultAction: daemonSettings.defaultPolicyAction,
  });

  // Create WebSocket manager
  const wsManager = new WebSocketManager(eventBus, {
    enablePtyPaste:
      process.env.CODEPIPER_WS_PTY_PASTE === "0"
        ? false
        : daemonSettings.terminalFeatures.wsPtyPasteEnabled,
    onPtyInput: async (sessionId: string, data: string) => {
      await enforceInputPolicyPreflight(ctx, sessionId, {
        kind: "text",
        input: data,
        newline: false,
      });
      await sessionManager.sendText(sessionId, data);
    },
    onPtyKey: async (sessionId: string, key: string) => {
      await enforceInputPolicyPreflight(ctx, sessionId, { kind: "keys", keys: [key] });
      await sessionManager.sendKeys(sessionId, [key]);
    },
    watchTerminal: (sessionId) => sessionManager.watchTerminal(sessionId),
  });
  const pushNotifier =
    options?.pushNotifier ?? new PushNotifier(db, eventBus, options?.pushNotifierOptions);
  pushNotifier.start();
  const apiRateLimiter = new ApiRateLimiter({
    maxRequests: positiveIntEnv("CODEPIPER_API_RATE_LIMIT_MAX", DEFAULT_API_RATE_LIMIT_MAX),
    windowMs: positiveIntEnv(
      "CODEPIPER_API_RATE_LIMIT_WINDOW_MS",
      DEFAULT_API_RATE_LIMIT_WINDOW_MS
    ),
  });

  const authService = options?.authService;
  const rateLimiter = options?.rateLimiter;

  // Hook secret for authenticating hook-forward requests
  let hookSecret = process.env.CODEPIPER_SECRET;
  if (!hookSecret) {
    hookSecret = crypto.randomBytes(32).toString("hex");
    process.env.CODEPIPER_SECRET = hookSecret;
    if (!isTestMode) {
      console.warn(
        "[security] CODEPIPER_SECRET was missing. Generated an ephemeral secret for this daemon process."
      );
    }
  }

  // Create route context
  const ctx: routes.RouteContext = {
    sessionManager,
    db,
    eventBus,
    policyEngine,
    authService,
    rateLimiter,
    hookSecret,
    restartDaemon: options?.onRestartRequested,
    pushNotifier,
  };

  const routeHandlers: Route[] = [
    // Health, metrics and version
    ["GET", /^\/health$/, routes.handleHealth],
    ["GET", /^\/metrics$/, routes.handleMetrics],
    ["GET", /^\/version$/, routes.handleVersion],
    ["GET", /^\/providers$/, routes.handleListProviders],

    ["GET", /^\/providers\/codex\/models$/, modelRoutes.handleBundledModels],

    // Parallel Git worktrees
    ["GET", /^\/parallel$/, parallelRoutes.handleList],
    ["POST", /^\/parallel$/, parallelRoutes.handleLaunch],
    ["GET", /^\/parallel\/([a-f0-9-]+)$/, parallelRoutes.handleCompare],
    ["GET", /^\/parallel\/([a-f0-9-]+)\/diff$/, parallelRoutes.handlePatch],
    ["GET", /^\/parallel\/([a-f0-9-]+)\/report\.zip$/, parallelRoutes.handleArchive],

    // Sessions
    ["GET", /^\/sessions$/, routes.handleListSessions],
    ["POST", /^\/sessions$/, routes.handleCreateSession],
    ["GET", /^\/session-launches\/([^/]+)$/, handleGetSessionLaunch],
    ["GET", /^\/sessions\/([a-zA-Z0-9-]+)$/, routes.handleGetSession],
    ["DELETE", /^\/sessions\/([a-zA-Z0-9-]+)$/, routes.handleDeleteSession],
    ["PUT", /^\/sessions\/([a-zA-Z0-9-]+)\/name$/, routes.handleUpdateSessionName],
    [
      "PUT",
      /^\/sessions\/([a-zA-Z0-9-]+)\/keep$/,
      (req, ctx, sessionId) => handleUpdateSessionKeep(req, ctx, sessionId, wsManager),
    ],
    [
      "PUT",
      /^\/sessions\/([a-zA-Z0-9-]+)\/tags$/,
      (req, ctx, sessionId) => handleUpdateSessionTags(req, ctx, sessionId, wsManager),
    ],

    // Session control
    ["POST", /^\/sessions\/([a-zA-Z0-9-]+)\/stop$/, routes.handleStopSession],
    ["POST", /^\/sessions\/([a-zA-Z0-9-]+)\/kill$/, routes.handleKillSession],
    ["POST", /^\/sessions\/([a-zA-Z0-9-]+)\/resume$/, routes.handleResumeSession],
    ["POST", /^\/sessions\/([a-zA-Z0-9-]+)\/recover$/, routes.handleRecoverSession],

    // Session input
    ["POST", /^\/sessions\/([a-zA-Z0-9-]+)\/paths$/, workspaceRoutes.handleSessionPaths],
    ["POST", /^\/sessions\/([a-zA-Z0-9-]+)\/send$/, routes.handleSendText],
    ["POST", /^\/sessions\/([a-zA-Z0-9-]+)\/keys$/, routes.handleSendKeys],

    // Model switching (claude-code only)
    ["PUT", /^\/sessions\/([a-zA-Z0-9-]+)\/model$/, modelRoutes.handleSwitchModel],
    ["GET", /^\/sessions\/([a-zA-Z0-9-]+)\/model$/, modelRoutes.handleGetModel],

    // Session-specific policies
    ["GET", /^\/sessions\/([a-zA-Z0-9-]+)\/policy$/, routes.handleGetSessionPolicy],
    ["PUT", /^\/sessions\/([a-zA-Z0-9-]+)\/policy$/, routes.handleSetSessionPolicy],

    // Session output (current terminal capture)
    ["GET", /^\/sessions\/([a-zA-Z0-9-]+)\/output$/, routes.handleGetSessionOutput],

    // Session resize
    ["POST", /^\/sessions\/([a-zA-Z0-9-]+)\/resize$/, routes.handleResizeSession],

    // Session image upload
    ["POST", /^\/sessions\/([a-zA-Z0-9-]+)\/upload-image$/, routes.handleUploadImage],

    ["POST", /^\/sessions\/([a-zA-Z0-9-]+)\/history$/, handleHistory],
    ["GET", /^\/sessions\/([a-zA-Z0-9-]+)\/export$/, handleExportSession],

    // Session events (all sources, or filtered by ?source=hook|transcript)
    ["GET", /^\/sessions\/([a-zA-Z0-9-]+)\/events$/, handleGetEvents],

    // Session notification preferences
    [
      "GET",
      /^\/sessions\/([a-zA-Z0-9-]+)\/notifications\/prefs$/,
      notificationRoutes.handleGetSessionNotificationPrefs,
    ],
    [
      "PUT",
      /^\/sessions\/([a-zA-Z0-9-]+)\/notifications\/prefs$/,
      notificationRoutes.handleUpdateSessionNotificationPrefs,
    ],

    // Notification inbox
    ["GET", /^\/notifications$/, notificationRoutes.handleListNotifications],
    ["GET", /^\/notifications\/counts$/, notificationRoutes.handleGetNotificationCounts],
    ["GET", /^\/notifications\/push\/status$/, notificationRoutes.handleGetPushStatus],
    ["POST", /^\/notifications\/push\/test$/, notificationRoutes.handleSendTestPushNotification],
    [
      "GET",
      /^\/notifications\/push\/subscriptions$/,
      notificationRoutes.handleListPushSubscriptions,
    ],
    [
      "PUT",
      /^\/notifications\/push\/subscriptions$/,
      notificationRoutes.handleUpsertPushSubscription,
    ],
    [
      "DELETE",
      /^\/notifications\/push\/subscriptions$/,
      notificationRoutes.handleDeletePushSubscription,
    ],
    ["POST", /^\/notifications\/read$/, notificationRoutes.handleMarkNotificationsRead],
    ["POST", /^\/notifications\/([0-9]+)\/read$/, notificationRoutes.handleMarkNotificationRead],

    // Hooks
    ["POST", /^\/hooks\/claude$/, handleHookEvent],

    // Auth
    ["GET", /^\/auth\/status$/, authRoutes.handleAuthStatus],
    ["POST", /^\/auth\/setup$/, authRoutes.handleAuthSetup],
    ["POST", /^\/auth\/login$/, authRoutes.handleAuthLogin],
    ["POST", /^\/auth\/logout$/, authRoutes.handleAuthLogout],
    ["POST", /^\/auth\/password$/, authRoutes.handleAuthChangePassword],
    ["POST", /^\/auth\/mfa\/setup$/, authRoutes.handleMfaSetup],
    ["POST", /^\/auth\/mfa\/verify$/, authRoutes.handleMfaVerify],
    ["GET", /^\/auth\/sessions$/, authRoutes.handleAuthSessions],
    ["POST", /^\/auth\/sessions\/revoke-all$/, authRoutes.handleAuthRevokeAll],
    // CLI-only auth routes (Unix socket access only, but registered here for routing)
    ["POST", /^\/auth\/cli\/reset-password$/, authRoutes.handleCliResetPassword],
    ["POST", /^\/auth\/cli\/reset-mfa$/, authRoutes.handleCliResetMfa],

    // Policies
    ["GET", /^\/policies$/, policyRoutes.handleListPolicies],
    ["POST", /^\/policies$/, policyRoutes.handleCreatePolicy],
    ["GET", /^\/policies\/([a-zA-Z0-9-]+)$/, policyRoutes.handleGetPolicy],
    ["PUT", /^\/policies\/([a-zA-Z0-9-]+)$/, policyRoutes.handleUpdatePolicy],
    ["DELETE", /^\/policies\/([a-zA-Z0-9-]+)$/, policyRoutes.handleDeletePolicy],

    // Policy Sets
    ["GET", /^\/policy-sets$/, policySetRoutes.handleListPolicySets],
    ["POST", /^\/policy-sets$/, policySetRoutes.handleCreatePolicySet],
    ["GET", /^\/policy-sets\/([a-zA-Z0-9-]+)$/, policySetRoutes.handleGetPolicySet],
    ["PUT", /^\/policy-sets\/([a-zA-Z0-9-]+)$/, policySetRoutes.handleUpdatePolicySet],
    ["DELETE", /^\/policy-sets\/([a-zA-Z0-9-]+)$/, policySetRoutes.handleDeletePolicySet],
    ["POST", /^\/policy-sets\/([a-zA-Z0-9-]+)\/policies$/, policySetRoutes.handleAddPolicyToSet],
    [
      "DELETE",
      /^\/policy-sets\/([a-zA-Z0-9-]+)\/policies\/([a-zA-Z0-9-]+)$/,
      policySetRoutes.handleRemovePolicyFromSet,
    ],
    // Session policy sets
    [
      "GET",
      /^\/sessions\/([a-zA-Z0-9-]+)\/policy-sets$/,
      policySetRoutes.handleGetSessionPolicySets,
    ],
    [
      "POST",
      /^\/sessions\/([a-zA-Z0-9-]+)\/policy-sets$/,
      policySetRoutes.handleApplyPolicySetToSession,
    ],
    [
      "DELETE",
      /^\/sessions\/([a-zA-Z0-9-]+)\/policy-sets\/([a-zA-Z0-9-]+)$/,
      policySetRoutes.handleRemovePolicySetFromSession,
    ],
    [
      "GET",
      /^\/sessions\/([a-zA-Z0-9-]+)\/effective-policies$/,
      policySetRoutes.handleGetEffectivePolicies,
    ],
    // Policy decisions (audit log)
    ["GET", /^\/policy-decisions$/, policySetRoutes.handleListPolicyDecisions],

    // Workspaces
    ["POST", /^\/workspaces\/browse$/, workspaceRoutes.handleBrowseFolders],
    ["GET", /^\/workspaces$/, workspaceRoutes.handleListWorkspaces],
    ["POST", /^\/workspaces$/, workspaceRoutes.handleCreateWorkspace],
    ["GET", /^\/workspaces\/([a-zA-Z0-9-]+)$/, workspaceRoutes.handleGetWorkspace],
    ["PUT", /^\/workspaces\/([a-zA-Z0-9-]+)$/, workspaceRoutes.handleUpdateWorkspace],
    ["DELETE", /^\/workspaces\/([a-zA-Z0-9-]+)$/, workspaceRoutes.handleDeleteWorkspace],

    // Env Sets
    ["GET", /^\/env-sets$/, envSetRoutes.handleListEnvSets],
    ["POST", /^\/env-sets$/, envSetRoutes.handleCreateEnvSet],
    ["GET", /^\/env-sets\/([a-zA-Z0-9-]+)$/, envSetRoutes.handleGetEnvSet],
    ["PUT", /^\/env-sets\/([a-zA-Z0-9-]+)$/, envSetRoutes.handleUpdateEnvSet],
    ["DELETE", /^\/env-sets\/([a-zA-Z0-9-]+)$/, envSetRoutes.handleDeleteEnvSet],

    // Daemon Settings
    ["GET", /^\/settings\/daemon$/, settingsRoutes.handleGetDaemonSettings],
    ["PUT", /^\/settings\/daemon$/, settingsRoutes.handleUpdateDaemonSettings],
    ["POST", /^\/settings\/daemon\/restart$/, settingsRoutes.handleRestartDaemon],

    // Session Validation
    ["POST", /^\/sessions\/validate$/, validationRoutes.handleValidateSession],
    ["POST", /^\/sessions\/validate-git$/, validationRoutes.handleValidateGit],

    // Analytics
    ["GET", /^\/analytics\/overview$/, analyticsRoutes.handleAnalyticsOverview],
    ["GET", /^\/analytics\/activity-timeline$/, analyticsRoutes.handleActivityTimeline],
    ["GET", /^\/analytics\/tokens-by-model$/, analyticsRoutes.handleTokensByModel],
    ["GET", /^\/analytics\/token-usage$/, analyticsRoutes.handleTokenUsage],
    ["GET", /^\/analytics\/sessions-by-provider$/, analyticsRoutes.handleSessionsByProvider],
    ["GET", /^\/analytics\/tool-usage$/, analyticsRoutes.handleToolUsage],
    ["GET", /^\/analytics\/policy-decisions$/, analyticsRoutes.handlePolicyDecisions],

    // Git operations
    ["POST", /^\/git\/retained-worktrees$/, gitRoutes.handleRetainedWorktrees],
    ["GET", /^\/sessions\/([a-zA-Z0-9-]+)\/git\/status$/, gitRoutes.handleGitStatus],
    ["POST", /^\/sessions\/([a-zA-Z0-9-]+)\/git\/versions$/, gitRoutes.handleGitVersions],
    ["GET", /^\/sessions\/([a-zA-Z0-9-]+)\/git\/branches$/, gitRoutes.handleGitBranches],
    ["GET", /^\/sessions\/([a-zA-Z0-9-]+)\/git\/log$/, gitRoutes.handleGitLog],
    ["GET", /^\/sessions\/([a-zA-Z0-9-]+)\/git\/diff$/, gitRoutes.handleGitDiff],
    ["GET", /^\/sessions\/([a-zA-Z0-9-]+)\/git\/file$/, gitRoutes.handleGitFile],
    ["GET", /^\/sessions\/([a-zA-Z0-9-]+)\/git\/file-raw$/, gitRoutes.handleGitFileRaw],
    ["GET", /^\/sessions\/([a-zA-Z0-9-]+)\/git\/diff-stat$/, gitRoutes.handleGitDiffStat],
    ["POST", /^\/sessions\/([a-zA-Z0-9-]+)\/git\/stage$/, gitRoutes.handleGitStage],
    ["POST", /^\/sessions\/([a-zA-Z0-9-]+)\/git\/unstage$/, gitRoutes.handleGitUnstage],

    // Terminal modes (scroll, search)
    ["GET", /^\/sessions\/([a-zA-Z0-9-]+)\/terminal\/info$/, terminalRoutes.handleGetTerminalInfo],
    ["POST", /^\/sessions\/([a-zA-Z0-9-]+)\/terminal\/mode$/, terminalRoutes.handleTerminalMode],
    [
      "POST",
      /^\/sessions\/([a-zA-Z0-9-]+)\/terminal\/scroll$/,
      terminalRoutes.handleTerminalScroll,
    ],
    [
      "POST",
      /^\/sessions\/([a-zA-Z0-9-]+)\/terminal\/search$/,
      terminalRoutes.handleTerminalSearch,
    ],
    [
      "POST",
      /^\/sessions\/([a-zA-Z0-9-]+)\/terminal\/transcribe$/,
      terminalRoutes.handleTerminalTranscribe,
    ],

    // Workflows
    ["GET", /^\/workflows$/, workflowRoutes.handleListWorkflows],
    ["POST", /^\/workflows$/, workflowRoutes.handleCreateWorkflow],
    ["GET", /^\/workflows\/executions\/([a-zA-Z0-9-]+)$/, workflowRoutes.handleGetExecutionById],
    [
      "POST",
      /^\/workflows\/executions\/([a-zA-Z0-9-]+)\/cancel$/,
      workflowRoutes.handleCancelExecutionById,
    ],
    ["GET", /^\/workflows\/([a-zA-Z0-9-_]+)$/, workflowRoutes.handleGetWorkflow],
    ["POST", /^\/workflows\/validate$/, workflowRoutes.handleValidateWorkflow],
    ["PUT", /^\/workflows\/([a-zA-Z0-9-_]+)$/, workflowRoutes.handleUpdateWorkflow],
    ["DELETE", /^\/workflows\/([a-zA-Z0-9-_]+)$/, workflowRoutes.handleDeleteWorkflow],
    ["POST", /^\/workflows\/([a-zA-Z0-9-_]+)\/execute$/, workflowRoutes.handleExecuteWorkflow],
    ["GET", /^\/workflows\/([a-zA-Z0-9-_]+)\/executions$/, workflowRoutes.handleListExecutions],
    [
      "GET",
      /^\/workflows\/([a-zA-Z0-9-_]+)\/executions\/([a-zA-Z0-9-]+)$/,
      workflowRoutes.handleGetExecution,
    ],
    [
      "POST",
      /^\/workflows\/([a-zA-Z0-9-_]+)\/executions\/([a-zA-Z0-9-]+)\/cancel$/,
      workflowRoutes.handleCancelExecution,
    ],
  ];

  // Server reference (will be set after Bun.serve)
  let serverRef: Server<unknown>;
  // Bun stops counting a disconnected client before its async handler finishes.
  let pendingHandlers = 0;

  // Create request handler
  const handleRequest = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const method = req.method;
    const pathname = url.pathname;

    // Handle WebSocket upgrade on /ws
    if (pathname === "/ws") {
      if (serverRef?.upgrade(req, { data: WS_UPGRADE_DATA })) {
        return new Response(null); // Upgrade successful, handled by websocket handlers
      }
      return new Response("WebSocket upgrade failed", { status: 400 });
    }

    const bodyLimitResult = await enforceRequestBodyLimit(req, pathname);
    if (bodyLimitResult instanceof Response) {
      return bodyLimitResult;
    }
    req = bodyLimitResult;

    // Find matching route
    for (const [routeMethod, pattern, handler] of routeHandlers) {
      if (routeMethod !== method) {
        continue;
      }

      const match = pathname.match(pattern);
      if (match) {
        pendingHandlers++;
        try {
          return await handler(req, ctx, ...match.slice(1));
        } catch (error) {
          // Handle JSON parsing errors
          if (error instanceof SyntaxError) {
            return Response.json({ error: "Invalid JSON in request body" }, { status: 400 });
          }

          // Log error and return 500 (no internal details in response)
          console.error("Error handling request:", error);
          return Response.json({ error: "Internal server error" }, { status: 500 });
        } finally {
          pendingHandlers--;
        }
      }
    }

    // Check if route exists but method is wrong
    const routeExists = routeHandlers.some(([, pattern]) => pathname.match(pattern));

    if (routeExists) {
      return Response.json(
        { error: `Method ${method} not allowed for ${pathname}` },
        { status: 405 }
      );
    }

    // No route found
    return Response.json({ error: `Not found: ${pathname}` }, { status: 404 });
  };

  // WebSocket handlers (shared between Unix and TCP servers)
  const wsHandlers = {
    maxPayloadLength: MAX_WS_MESSAGE_BYTES,
    open(ws: ServerWebSocket<unknown>) {
      wsManager.handleConnection(ws);
    },
    message(ws: ServerWebSocket<unknown>, message: string | Buffer) {
      try {
        const data = parseWsMessage(message);
        wsManager.handleMessage(ws, data);
      } catch (error) {
        console.error("WebSocket message error:", error);
        const errorMessage = error instanceof Error ? error.message : "Invalid message";
        const normalized = errorMessage.toLowerCase();
        if (normalized.includes("too large")) {
          ws.close(1009, "Message too large");
          return;
        }
        if (normalized.includes("rate limit")) {
          ws.close(1013, "Rate limit exceeded");
          return;
        }
        ws.send(JSON.stringify({ error: errorMessage }));
      }
    },
    close(ws: ServerWebSocket<unknown>) {
      wsManager.handleDisconnect(ws);
    },
    drain(ws: ServerWebSocket<unknown>) {
      wsManager.handleDrain(ws);
    },
  };

  // Start main server on unix socket
  try {
    serverRef = Bun.serve({
      unix: socketPath,
      fetch(request, server) {
        allowLaunchTime(server, request, new URL(request.url).pathname);
        return handleRequest(request);
      },
      websocket: wsHandlers,
      maxRequestBodySize: MAX_IMAGE_BODY_SIZE,
    });
    // Restrict socket to owner only (prevents other local users from connecting)
    fs.chmodSync(socketPath, 0o600);
  } catch (err: any) {
    pushNotifier.stop();
    if (err?.code === "EADDRINUSE") {
      throw new Error(
        `Socket ${socketPath} is already in use. Another daemon may be running.\n` +
          `  Kill it with: pkill -f "bun.*daemon" or rm ${socketPath}`
      );
    }
    throw err;
  }

  const server = serverRef;
  let wsServer: Server<unknown> | undefined;
  let httpServer: Server<unknown> | null = null;

  const shutdown = () => {
    pushNotifier.stop();
    wsManager.shutdown();
    server.stop(true);
    wsServer?.stop(true);
    httpServer?.stop(true);
    apiRateLimiter.destroy();
  };

  // The token comes from the cookie or the Authorization header, never from a query parameter.
  const upgradeSocket = (target: Server<unknown>, req: Request): Response => {
    if (authService) {
      const tokenHash = extractAndHashToken(req);
      if (!(tokenHash && authService.validateSession(tokenHash))) {
        return Response.json({ error: "Authentication required" }, { status: 401 });
      }
    }
    if (target.upgrade(req, { data: WS_UPGRADE_DATA })) {
      return new Response(null);
    }
    return new Response("WebSocket upgrade failed", { status: 400 });
  };

  // Also start WebSocket server on TCP for clients that don't support Unix socket WebSockets
  // In test mode, use port 0 to get random available port
  const wsPort = isTestMode ? 0 : Number.parseInt(process.env.CODEPIPER_WS_PORT || "9999", 10);

  try {
    wsServer = Bun.serve({
      port: wsPort,
      hostname: "127.0.0.1",
      fetch: async (req, server) => {
        const url = new URL(req.url);
        if (url.pathname === "/ws") {
          return rejectNonLocalOrigin(req) ?? upgradeSocket(server, req);
        }
        return new Response("WebSocket endpoint only - use Unix socket for HTTP API", {
          status: 400,
        });
      },
      websocket: wsHandlers,
      maxRequestBodySize: MAX_IMAGE_BODY_SIZE,
    });
  } catch (err: any) {
    shutdown();
    cleanupSocketFile(socketPath);
    if (err?.code === "EADDRINUSE") {
      throw new Error(
        `WebSocket port ${wsPort} is already in use. Check codepiper daemon status.\n` +
          "To choose another port, set CODEPIPER_WS_PORT before starting the daemon."
      );
    }
    throw err;
  }

  // HTTP server: starts in development mode OR when webDir is provided
  const isDevelopment = process.env.NODE_ENV === "development";
  const webDir = options?.webDir;
  const shouldStartHttp = isDevelopment || webDir;
  const httpPort =
    options?.httpPort ?? Number.parseInt(process.env.CODEPIPER_HTTP_PORT || "3000", 10);

  // Create HTTP request handler that serves API + static files (with auth)
  const httpFetchHandler = async (req: Request, server: Server<unknown>): Promise<Response> => {
    const url = new URL(req.url);
    const pathname = url.pathname;

    if (pathname === "/ws") {
      const originReject = rejectNonLocalOrigin(req);
      if (originReject) return addSecurityHeaders(originReject);
      return upgradeSocket(server, req);
    }

    // Determine the API path (strip /api prefix if present)
    const isApiRoute = pathname.startsWith("/api");
    const apiPath = isApiRoute ? pathname.replace(/^\/api/, "") || "/" : pathname;

    if (isApiRoute) {
      const csrfReject = rejectCrossSiteApiRequest(req);
      if (csrfReject) {
        return addSecurityHeaders(csrfReject);
      }
    }

    // Block CLI-only routes from HTTP — always, regardless of auth config
    if (isApiRoute && apiPath.startsWith("/auth/cli/")) {
      return addSecurityHeaders(Response.json({ error: "Not found" }, { status: 404 }));
    }

    // Auth enforcement for API routes
    if (authService && isApiRoute && !isPublicRoute(req.method, apiPath)) {
      const sessionTokenHash = extractAndHashToken(req);
      if (sessionTokenHash) {
        if (!authService.validateSession(sessionTokenHash)) {
          return addSecurityHeaders(
            Response.json(
              {
                error: "Session expired",
                mfaSetupRequired: authService.isMfaSetupPending(),
              },
              { status: 401 }
            )
          );
        }
        authService.touchSession(sessionTokenHash);
      } else {
        // The MFA setup routes also accept the onboarding cookie while that setup is pending.
        const onboardingTokenHash = isMfaOnboardingRoute(apiPath)
          ? extractAndHashOnboardingToken(req)
          : null;
        if (!(onboardingTokenHash && authService.validateOnboardingToken(onboardingTokenHash))) {
          return addSecurityHeaders(
            Response.json(
              {
                error: "Authentication required",
                setupRequired: authService.isSetupRequired(),
                mfaSetupRequired: authService.isMfaSetupPending(),
              },
              { status: 401 }
            )
          );
        }
      }
    }

    // Route API requests
    if (isApiRoute) {
      // Basic API abuse protection for browser-facing HTTP routes.
      const clientIp = getClientIp(req, server);
      const rateLimit = apiRateLimiter.consume(clientIp);
      if (!rateLimit.allowed) {
        const retryAfterSeconds = Math.max(1, Math.ceil((rateLimit.retryAfterMs ?? 0) / 1000));
        return addSecurityHeaders(
          new Response(
            JSON.stringify({ error: "Too many requests", retryAfter: retryAfterSeconds }),
            {
              status: 429,
              headers: {
                "Content-Type": "application/json",
                "Retry-After": String(retryAfterSeconds),
              },
            }
          )
        );
      }

      allowLaunchTime(server, req, apiPath);
      const apiUrl = new URL(apiPath + url.search, url.origin);
      const apiReq = new Request(apiUrl.toString(), req);
      const response = await handleRequest(apiReq);
      return addSecurityHeaders(response);
    }

    // Static file serving (only when webDir is configured)
    if (webDir) {
      const relativePath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      const filePath = path.resolve(webDir, relativePath);

      // Path traversal protection
      if (!isPathWithinBaseDir(webDir, filePath)) {
        return addSecurityHeaders(new Response("Forbidden", { status: 403 }));
      }

      const file = Bun.file(filePath);
      if (await file.exists()) {
        if (!isRealPathWithinBaseDir(webDir, filePath)) {
          return addSecurityHeaders(new Response("Forbidden", { status: 403 }));
        }
        return dashboardAsset(req, relativePath, file, (target) =>
          isRealPathWithinBaseDir(webDir, target)
        );
      }

      // SPA fallback: serve index.html for client-side routing
      const indexPath = path.join(webDir, "index.html");
      const indexFile = Bun.file(indexPath);
      if (await indexFile.exists()) {
        if (!isRealPathWithinBaseDir(webDir, indexPath)) {
          return addSecurityHeaders(new Response("Forbidden", { status: 403 }));
        }
        return addSecurityHeaders(
          new Response(indexFile, { headers: { "Content-Type": "text/html" } })
        );
      }
    }

    // For browser requests (Accept: text/html), return an HTML redirect to root
    // instead of raw JSON — handles SPA route refreshes when webDir is missing
    const acceptHeader = req.headers.get("Accept") || "";
    if (acceptHeader.includes("text/html")) {
      return addSecurityHeaders(
        new Response(
          `<!DOCTYPE html><html><head><meta http-equiv="refresh" content="0;url=/"></head><body>Redirecting...</body></html>`,
          { status: 302, headers: { "Content-Type": "text/html", Location: "/" } }
        )
      );
    }

    return addSecurityHeaders(Response.json({ error: `Not found: ${pathname}` }, { status: 404 }));
  };

  if (shouldStartHttp && httpPort > 0) {
    try {
      httpServer = Bun.serve({
        port: httpPort,
        hostname: "127.0.0.1",
        fetch: httpFetchHandler,
        websocket: wsHandlers,
        maxRequestBodySize: MAX_IMAGE_BODY_SIZE,
      });
    } catch (err: any) {
      shutdown();
      cleanupSocketFile(socketPath);
      if (err?.code === "EADDRINUSE") {
        throw new Error(
          `HTTP port ${httpPort} is already in use. Check codepiper daemon status.\n` +
            "Choose an available dashboard port with --port, or use --port 0 to disable HTTP."
        );
      }
      throw err;
    }
    if (webDir) {
      console.log(`Web dashboard: http://127.0.0.1:${httpServer.port}`);
    } else {
      console.log(`Development HTTP server running on http://127.0.0.1:${httpServer.port}`);
    }
  }

  // Return server interface
  return {
    wsManager,
    wsPort: wsServer.port ?? wsPort, // Use actual assigned port (important when port 0 is used)
    httpPort: httpServer?.port ?? 0,
    eventBus,
    db,
    hasPendingRequests() {
      return (
        pendingHandlers > 0 || server.pendingRequests > 0 || (httpServer?.pendingRequests ?? 0) > 0
      );
    },
    async stop() {
      shutdown();
      db.close();
      cleanupSocketFile(socketPath);
    },
  };
}
