/**
 * SessionManager - manages lifecycle of all sessions
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { stripVTControlCharacters } from "node:util";
import type {
  BillingMode,
  EventBus,
  ProviderId,
  SessionHandle,
  SessionStatus,
} from "../../../core";
import { SessionNotFoundError } from "../../../core";
import type { ParallelSlot } from "../../../core/src/parallel";
import { forkSource, type ProviderSession, resumeTarget } from "../../../core/src/providerSession";
import type { WebSocketManager } from "../api/ws";
import type { Database } from "../db/db";
import { GitUtils } from "../git/gitUtils";
import { verifySessionWorktree } from "../git/worktreeIdentity";
import { resolveCodexAppServerSpikeState } from "../providers/codexAppServerScaffold";
import { getProviderDefinition, getProviderLaunchError } from "../providers/registry";
import type { ProviderCapabilities, ProviderResumeTarget } from "../providers/types";
import { PTYProcess } from "./ptyProcess";
import { ACTIVE_SESSION_STATUSES, listActiveDbSessions } from "./sessionRecovery";
import {
  type TerminalCursor,
  type TerminalInfo,
  type TerminalMode,
  TmuxSession,
} from "./tmuxSession";
import { hasTmuxSession, TmuxSessionMissingError, TmuxUnavailableError } from "./tmuxSessionProbe";
import { TranscriptTailer } from "./transcriptTailer";

export interface CreateSessionOptions {
  provider: ProviderId;
  cwd: string;
  env?: Record<string, string>;
  args?: string[];
  billingMode?: BillingMode;
  requireApiKey?: boolean;
  dangerousMode?: boolean;
  envSetIds?: string[];
  providerResume?: ProviderResumeTarget;
  /**
   * Internal: preserve a stable CodePiper session id (used by /sessions/:id/resume).
   */
  sessionIdOverride?: string;
  /**
   * Internal: when true, update existing DB row instead of inserting a new one.
   */
  reuseExistingRecord?: boolean;
  worktree?: {
    branch: string;
    createBranch: boolean;
    startPoint?: string;
    keep?: boolean;
  };
  parallel?: ParallelSlot;
}

interface LaunchMetadata {
  args: string[];
  billingMode: BillingMode;
  envSetIds: string[];
}

interface SessionMetadataShape extends Record<string, unknown> {
  launch?: LaunchMetadata;
  providerSession?: ProviderSession;
  ui?: Record<string, unknown>;
  security?: {
    dangerousMode?: boolean;
    codexHostAccessProfileEnabled?: boolean;
  };
  experimental?: Record<string, unknown>;
  worktree?: Record<string, unknown>;
  parallel?: ParallelSlot;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function usesCheckout(cwd: string, root: string): boolean {
  const inside = (directory: string) => directory === root || directory.startsWith(root + path.sep);
  return inside(path.resolve(cwd)) || inside(fs.realpathSync(cwd));
}

// Union type for session processes (PTY or Tmux)
type SessionProcess = PTYProcess | TmuxSession;

interface ManagedSession extends SessionHandle {
  process: SessionProcess;
}

const PTY_SPECIAL_KEY_SEQUENCES: Record<string, string> = {
  enter: "\r",
  escape: "\x1b",
  esc: "\x1b",
  tab: "\t",
  "shift+tab": "\x1b[Z",
  backspace: "\x7f",
  delete: "\x1b[3~",
  insert: "\x1b[2~",
  home: "\x1b[H",
  end: "\x1b[F",
  pageup: "\x1b[5~",
  pagedown: "\x1b[6~",
  up: "\x1b[A",
  down: "\x1b[B",
  right: "\x1b[C",
  left: "\x1b[D",
  f1: "\x1bOP",
  f2: "\x1bOQ",
  f3: "\x1bOR",
  f4: "\x1bOS",
  f5: "\x1b[15~",
  f6: "\x1b[17~",
  f7: "\x1b[18~",
  f8: "\x1b[19~",
  f9: "\x1b[20~",
  f10: "\x1b[21~",
  f11: "\x1b[23~",
  f12: "\x1b[24~",
};

const TMUX_SPECIAL_KEY_MAP: Record<string, string> = {
  enter: "Enter",
  escape: "Escape",
  esc: "Escape",
  tab: "Tab",
  "shift+tab": "BTab",
  backspace: "BSpace",
  delete: "DC",
  insert: "IC",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  f1: "F1",
  f2: "F2",
  f3: "F3",
  f4: "F4",
  f5: "F5",
  f6: "F6",
  f7: "F7",
  f8: "F8",
  f9: "F9",
  f10: "F10",
  f11: "F11",
  f12: "F12",
};

function resolveCtrlSequence(token: string): string | null {
  if (/^[a-z]$/.test(token)) {
    return String.fromCharCode(token.charCodeAt(0) - 96);
  }

  const ctrlSymbolMap: Record<string, string> = {
    "@": "\x00",
    space: "\x00",
    "2": "\x00",
    "[": "\x1b",
    "3": "\x1b",
    "\\": "\x1c",
    "4": "\x1c",
    "]": "\x1d",
    "5": "\x1d",
    "^": "\x1e",
    "6": "\x1e",
    _: "\x1f",
    "-": "\x1f",
    "/": "\x1f",
    "7": "\x1f",
    "?": "\x7f",
    "8": "\x7f",
  };

  return ctrlSymbolMap[token] ?? null;
}

function resolveAltSequence(token: string): string | null {
  if (token === "space") {
    return " ";
  }
  if (token.length === 1) {
    return token;
  }
  return null;
}

/** Maximum number of concurrent active sessions to prevent resource exhaustion */
const MAX_CONCURRENT_SESSIONS = 50;

/**
 * Safe subset of daemon environment keys to forward to sessions.
 * Only basic system variables are included to prevent leaking secrets
 * (e.g. AWS keys, DB URLs) from the daemon process to Claude Code.
 */
const SAFE_INHERITED_ENV_KEYS = new Set([
  "PATH",
  "HOME",
  "USER",
  "SHELL",
  "TERM",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TMPDIR",
  "TZ",
  "EDITOR",
  "VISUAL",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_RUNTIME_DIR",
  "XDG_CACHE_HOME",
]);

const CODEX_SESSION_BANNER_REGEX =
  /(?:^|[\r\n])[ \t]*codex session[ \t]+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})[ \t]*[\r\n]/i;
const CODEX_SESSION_BANNER_BUFFER_BYTES = 512;

function generateEphemeralHookSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function ensurePrivateDirectory(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // best-effort on non-POSIX filesystems
  }
}

function getHomeDir(): string {
  return process.env.HOME || os.homedir();
}

export function isDangerousModeMetadata(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return false;
  }

  const security = (metadata as Record<string, unknown>).security;
  if (!security || typeof security !== "object" || Array.isArray(security)) {
    return false;
  }

  return (security as Record<string, unknown>).dangerousMode === true;
}

export class SessionManager {
  private readonly socketPath: string;
  private sessions = new Map<string, ManagedSession>();
  private readonly pendingLaunches = new Map<string, string>();
  private readonly removingWorktrees = new Set<string>();
  private readonly terminations = new Map<string, Promise<void>>();
  private readonly pendingAdoptions = new Map<string, Promise<SessionHandle>>();
  private tailers = new Map<string, TranscriptTailer>();
  private inputQueueBySession = new Map<string, Promise<void>>();
  private codexBannerBufferBySession = new Map<string, string>();
  private db: Database;
  private eventBus: EventBus;
  private wsManager?: WebSocketManager;

  /**
   * Root directory for per-session runtime files.
   */
  getSessionsRootDir(): string {
    return `${getHomeDir()}/.codepiper/sessions`;
  }

  /**
   * Get the image upload directory for a session.
   * Images uploaded via the web dashboard are saved here and referenced by file path.
   */
  getSessionRuntimeDir(sessionId: string): string {
    return `${this.getSessionsRootDir()}/${sessionId}`;
  }

  /**
   * Get the image upload directory for a session.
   * Images uploaded via the web dashboard are saved here and referenced by file path.
   */
  getImageDir(sessionId: string): string {
    return `${this.getSessionRuntimeDir(sessionId)}/images`;
  }

  constructor(
    db: Database,
    eventBus: EventBus,
    socketPath = process.env.CODEPIPER_UNIX_SOCK ||
      process.env.CODEPIPER_SOCKET ||
      "/tmp/codepiper.sock"
  ) {
    this.db = db;
    this.eventBus = eventBus;
    this.socketPath = socketPath;
  }

  /**
   * Set WebSocketManager for PTY output broadcasting.
   * Called after daemon initialization to wire up WebSocket streaming.
   */
  setWebSocketManager(wsManager: WebSocketManager): void {
    this.wsManager = wsManager;
  }

  getProviderCapabilities(providerId: ProviderId): ProviderCapabilities {
    return getProviderDefinition(providerId).capabilities;
  }

  isSessionDangerousMode(sessionId: string): boolean {
    const session = this.getSession(sessionId);
    return isDangerousModeMetadata(session?.metadata);
  }

  canStart(count: number): boolean {
    return this.sessions.size + this.pendingLaunches.size + count <= MAX_CONCURRENT_SESSIONS;
  }

  async createSession(options: CreateSessionOptions): Promise<SessionHandle> {
    if (!this.canStart(1)) {
      throw new Error(
        `Maximum concurrent sessions (${MAX_CONCURRENT_SESSIONS}) reached. Stop an existing session first.`
      );
    }
    const sessionId = options.sessionIdOverride ?? crypto.randomUUID();
    if (
      this.pendingLaunches.has(sessionId) ||
      this.pendingAdoptions.has(sessionId) ||
      this.sessions.has(sessionId)
    ) {
      throw new Error("This session is already starting or running.");
    }
    this.pendingLaunches.set(sessionId, options.cwd);
    try {
      return await this.launchSession(options, sessionId);
    } finally {
      this.pendingLaunches.delete(sessionId);
    }
  }

  private async launchSession(
    options: CreateSessionOptions,
    sessionId: string
  ): Promise<SessionHandle> {
    const { provider, cwd, env = {}, args = [], providerResume, reuseExistingRecord } = options;
    const dangerousMode = options.dangerousMode === true;
    const providerDefinition = getProviderDefinition(provider);
    const launchError = getProviderLaunchError(providerDefinition, options);
    if (launchError) {
      throw new Error(launchError);
    }

    if (!fs.existsSync(cwd)) {
      throw new Error(`Working directory does not exist: ${cwd}`);
    }
    this.checkDirectoryAvailable(cwd);

    const existingDbSession = reuseExistingRecord ? this.db.getSession(sessionId) : undefined;
    if (reuseExistingRecord && !existingDbSession) {
      throw new SessionNotFoundError(sessionId);
    }

    const billingMode = options.billingMode ?? "subscription";
    const daemonSettings = this.db.getDaemonSettings();
    const codexAppServerSpike =
      provider === "codex"
        ? resolveCodexAppServerSpikeState({
            terminalFeatures: daemonSettings.terminalFeatures,
          })
        : undefined;

    // Start with safe subset of process.env, then merge user-provided env
    const sessionEnv: Record<string, string> = {};
    for (const key of SAFE_INHERITED_ENV_KEYS) {
      const value = process.env[key];
      if (value !== undefined) {
        sessionEnv[key] = value;
      }
    }

    // Optional SSH agent forwarding for git operations inside tmux sessions.
    if (daemonSettings.forwardSshAuthSock) {
      const sshAuthSock = process.env.SSH_AUTH_SOCK;
      if (sshAuthSock) {
        sessionEnv.SSH_AUTH_SOCK = sshAuthSock;
      }
      const sshAgentPid = process.env.SSH_AGENT_PID;
      if (sshAgentPid) {
        sessionEnv.SSH_AGENT_PID = sshAgentPid;
      }
    }

    // Merge user-provided env (overrides safe defaults)
    for (const [key, value] of Object.entries(env)) {
      if (value !== undefined) {
        sessionEnv[key] = value;
      }
    }

    // Merge env sets if provided (later sets override on key collision)
    // NOTE: This must happen BEFORE billing-mode scrubbing so env sets
    // cannot re-inject ANTHROPIC_API_KEY in subscription mode.
    if (options.envSetIds && options.envSetIds.length > 0) {
      for (const envSetId of options.envSetIds) {
        const vars = this.db.decryptEnvSetVars(envSetId);
        Object.assign(sessionEnv, vars);
      }
    }

    // Handle API key based on billing mode (after env set merge)
    if (billingMode === "api") {
      // In API mode, preserve ANTHROPIC_API_KEY (from user env or process.env)
      if (!sessionEnv.ANTHROPIC_API_KEY && process.env.ANTHROPIC_API_KEY) {
        sessionEnv.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
      }
      if (options.requireApiKey && !sessionEnv.ANTHROPIC_API_KEY?.trim()) {
        throw new Error(
          "Claude workflow steps require API billing. Configure ANTHROPIC_API_KEY in the daemon environment."
        );
      }
      if (!sessionEnv.ANTHROPIC_API_KEY) {
        console.warn(
          `[Session ${sessionId}] billingMode is "api" but ANTHROPIC_API_KEY is not set`
        );
      }
    } else {
      // In subscription mode, scrub API key (env sets cannot override this)
      delete sessionEnv.ANTHROPIC_API_KEY;
    }

    // Always scrub — controls session nesting, not billing
    delete sessionEnv.CLAUDECODE;

    if (codexAppServerSpike?.enrolled) {
      // Scaffold marker for future app-server adapter wiring.
      sessionEnv.CODEPIPER_CODEX_APP_SERVER_SPIKE = "1";
    }

    if (provider === "opencode" && !Bun.which("opencode", { PATH: sessionEnv.PATH, cwd })) {
      throw new Error("OpenCode CLI was not found on the session PATH. Run codepiper doctor.");
    }

    // Handle worktree creation if requested
    let effectiveCwd = cwd;
    let worktreeMetadata: Record<string, any> | undefined;

    if (options.worktree) {
      const { branch, createBranch, startPoint } = options.worktree;

      const isRepo = await GitUtils.isGitRepo(cwd);
      if (!isRepo) {
        throw new Error(`Not a git repository: ${cwd}`);
      }

      const repoRoot = await GitUtils.getRepoRoot(cwd);
      const worktreePath = GitUtils.getWorktreePath(repoRoot, sessionId);

      // Check if branch is already checked out elsewhere
      if (!createBranch) {
        const branchCheck = await GitUtils.isBranchCheckedOut(repoRoot, branch);
        if (branchCheck.checkedOut) {
          throw new Error(
            `Branch '${branch}' is already checked out${branchCheck.worktreePath ? ` in ${branchCheck.worktreePath}` : ""}`
          );
        }
      }

      await GitUtils.createWorktree({
        repoPath: repoRoot,
        worktreePath,
        branch,
        createBranch,
        startPoint,
      });

      effectiveCwd = worktreePath;
      worktreeMetadata = {
        repoRoot,
        worktreePath,
        branch,
        createdBranch: createBranch,
        originalCwd: cwd,
        keep: options.worktree.keep === true || Boolean(options.parallel),
        ...(startPoint && { startPoint }),
      };
    }

    // Create image upload directory for this session
    ensurePrivateDirectory(this.getSessionsRootDir());
    const runtimeDir = this.getSessionRuntimeDir(sessionId);
    const imageDir = this.getImageDir(sessionId);
    ensurePrivateDirectory(runtimeDir);
    ensurePrivateDirectory(imageDir);

    let sessionProcess: SessionProcess;
    try {
      let settingsPath: string | undefined;
      if (providerDefinition.prepareSession) {
        let secret = process.env.CODEPIPER_SECRET;
        if (!secret) {
          secret = generateEphemeralHookSecret();
          process.env.CODEPIPER_SECRET = secret;
          if (!(process.env.NODE_ENV === "test" || process.env.BUN_TEST === "1")) {
            console.warn(
              "[security] CODEPIPER_SECRET was missing during session creation. Generated an ephemeral secret for this daemon process."
            );
          }
        }

        const preparation = await providerDefinition.prepareSession({
          sessionId,
          runtimeDir,
          socketPath: this.socketPath,
          secret,
        });
        settingsPath = preparation.settingsPath;
      }

      const command = providerDefinition.buildCommand({
        sessionId,
        settingsPath,
        providerArgs: args,
        dangerousMode,
        providerResume,
        codexHostAccessProfileEnabled: daemonSettings.codexHostAccessProfileEnabled,
        terminalFeatures: daemonSettings.terminalFeatures,
      });

      if (providerDefinition.runtime === "tmux") {
        const outputLogPath = `${runtimeDir}/output.log`;

        sessionProcess = new TmuxSession({
          sessionName: `codepiper-${sessionId}`,
          command,
          cwd: effectiveCwd,
          env: sessionEnv,
          cols: 120,
          rows: 30,
          outputLogPath,
          onData: (data, cursor) => this.handlePtyData(sessionId, data, cursor),
          onExit: (exitCode, signal) => this.handlePtyExit(sessionId, exitCode, signal),
          onModeChange: (mode) => this.handleModeChange(sessionId, mode),
        });
        await sessionProcess.create();
      } else {
        sessionProcess = new PTYProcess({
          command,
          cwd: effectiveCwd,
          env: sessionEnv,
          cols: 120,
          rows: 30,
          onData: (data) => this.handlePtyData(sessionId, data),
          onExit: (exitCode, signal) => this.handlePtyExit(sessionId, exitCode, signal),
        });
      }
    } catch (error) {
      this.cleanupSessionSecretFiles(sessionId);
      this.cleanupImageDir(sessionId);
      throw error;
    }

    const prior = (existingDbSession?.metadata ?? {}) as SessionMetadataShape;
    const metadata: SessionMetadataShape = {
      ...(prior.ui && { ui: prior.ui }),
      ...(prior.worktree && { worktree: prior.worktree }),
      ...(prior.parallel && { parallel: prior.parallel }),
    };
    if (options.parallel) metadata.parallel = options.parallel;
    metadata.launch = {
      args,
      billingMode,
      envSetIds: options.envSetIds ?? [],
    };
    if (providerResume?.mode === "fork") {
      metadata.providerSession = {
        parentId: providerResume.providerSessionId,
        mode: "fork",
        source: "awaiting-fork-id",
      };
    } else if (providerResume) {
      metadata.providerSession = {
        id: providerResume.providerSessionId,
        mode: providerResume.mode ?? "resume",
        source: "user-supplied",
      };
    } else if (provider === "claude-code") {
      metadata.providerSession = {
        id: sessionId,
        mode: "resume",
        source: "codepiper-session-id",
      };
    } else if (provider === "codex") {
      metadata.providerSession = {
        mode: "resume",
        source: "codex-auto-detect-pending",
      };
    }
    if (worktreeMetadata) {
      metadata.worktree = worktreeMetadata;
    }
    if (dangerousMode) {
      metadata.security = { dangerousMode: true };
    }
    if (provider === "codex" && daemonSettings.codexHostAccessProfileEnabled) {
      metadata.security = {
        ...(metadata.security ?? {}),
        codexHostAccessProfileEnabled: true,
      };
    }
    if (codexAppServerSpike?.configured) {
      metadata.experimental = {
        codexAppServerSpike: {
          configured: codexAppServerSpike.configured,
          enrolled: codexAppServerSpike.enrolled,
          mode: codexAppServerSpike.mode,
        },
      };
    }
    const sessionMetadata = Object.keys(metadata).length > 0 ? metadata : undefined;

    const now = new Date();
    const session: ManagedSession = {
      id: sessionId,
      provider,
      cwd: effectiveCwd,
      status: "STARTING" as SessionStatus,
      createdAt: existingDbSession?.createdAt ?? now,
      updatedAt: now,
      pid: sessionProcess.pid,
      process: sessionProcess,
      metadata: sessionMetadata,
    };

    // A failed default policy write must never leave a runnable, unprotected session.
    try {
      this.db.db.transaction(() => {
        if (reuseExistingRecord) {
          if (!this.db.getSession(sessionId)) throw new SessionNotFoundError(sessionId);
          this.db.updateSession(sessionId, {
            status: "STARTING",
            pid: sessionProcess.pid,
            metadata: sessionMetadata,
          });
          return;
        }
        this.db.createSession({
          id: sessionId,
          provider,
          cwd: effectiveCwd,
          status: "STARTING",
          createdAt: session.createdAt,
          pid: sessionProcess.pid,
          metadata: sessionMetadata,
        });
        const defaultSet = this.db.getDefaultPolicySet();
        if (defaultSet) this.db.applyPolicySetToSession(sessionId, defaultSet.id);
      })();
    } catch (error) {
      try {
        await sessionProcess.kill("SIGKILL");
      } catch {
        if (sessionProcess instanceof TmuxSession) sessionProcess.detach();
        console.warn(`Failed to stop unregistered session ${sessionId}. Check tmux list-sessions.`);
      }
      this.cleanupSessionSecretFiles(sessionId);
      this.cleanupImageDir(sessionId);
      throw error;
    }
    this.sessions.set(sessionId, session);

    // Broadcast session state change to WebSocket subscribers
    const handle = this.toHandle(session);
    if (this.wsManager) {
      this.wsManager.broadcastSessionChange(
        reuseExistingRecord
          ? ({
              type: "session_updated",
              session: handle,
            } as any)
          : ({
              type: "session_created",
              session: handle,
            } as any)
      );
    }

    return handle;
  }

  getSession(sessionId: string): SessionHandle | undefined {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return undefined;
    }
    return this.toHandle(session);
  }

  /**
   * Register a session for testing or external session management.
   */
  registerSession(handle: SessionHandle, process: SessionProcess): void {
    this.sessions.set(handle.id, { ...handle, process });
  }

  /**
   * Re-adopt an orphaned session whose tmux is still alive but not tracked in memory.
   * Used on daemon restart and via the POST /sessions/:id/recover endpoint.
   */
  async recoverSession(sessionId: string): Promise<SessionHandle> {
    return this.adoptSession(sessionId);
  }

  /**
   * Reopen a closed session by delegating to provider-native resume behavior.
   * This requires a persisted provider session id in metadata.
   */
  async resumeSession(sessionId: string): Promise<SessionHandle> {
    if (this.terminations.has(sessionId)) throw new Error("The terminal is still stopping.");
    const existing = this.sessions.get(sessionId);
    if (existing) {
      return this.toHandle(existing);
    }

    const dbSession = this.db.getSession(sessionId);
    if (!dbSession) {
      throw new SessionNotFoundError(sessionId);
    }

    const present = await hasTmuxSession(`codepiper-${sessionId}`);
    if (present === null) throw new TmuxUnavailableError();
    if (present) {
      throw new Error(
        `Session ${sessionId} still has a live tmux runtime. Use recover to re-adopt it.`
      );
    }

    const provider = getProviderDefinition(dbSession.provider);
    if (provider.capabilities.interactiveOnly) {
      throw new Error(`Open a new ${provider.label} terminal to select a previous conversation.`);
    }

    const metadata = (dbSession.metadata ?? {}) as SessionMetadataShape;
    const launch = metadata.launch;

    const providerSessionId = resumeTarget(dbSession);
    if (!providerSessionId) {
      if (metadata.providerSession?.mode === "fork") {
        throw new Error(
          "The fork's conversation ID is unknown. Use Resume by ID with the new conversation ID. The original conversation was not reopened."
        );
      }
      throw new Error(
        `Provider session id is unavailable for ${dbSession.provider}. Start a new session with Resume by ID.`
      );
    }

    await verifySessionWorktree(dbSession);
    return await this.createSession({
      provider: dbSession.provider,
      cwd: dbSession.cwd,
      args: launch?.args ?? [],
      billingMode: launch?.billingMode ?? "subscription",
      dangerousMode: isDangerousModeMetadata(metadata),
      envSetIds: launch?.envSetIds ?? [],
      providerResume: {
        providerSessionId,
        mode: "resume",
      },
      sessionIdOverride: sessionId,
      reuseExistingRecord: true,
    });
  }

  // The asynchronous probe may have overlapped a launch or a more recent status update.
  markMissingSessionStopped(snapshot: SessionHandle): SessionHandle {
    const { id } = snapshot;
    const managed = this.getSession(id);
    if (managed) return managed;
    const current = this.db.getSession(id);
    if (!current) throw new SessionNotFoundError(id);
    if (
      this.pendingLaunches.has(id) ||
      !ACTIVE_SESSION_STATUSES.includes(current.status) ||
      current.status !== snapshot.status ||
      current.updatedAt.getTime() !== snapshot.updatedAt.getTime()
    ) {
      return current;
    }
    this.db.updateSession(id, { status: "STOPPED" });
    return { ...current, status: "STOPPED" };
  }

  async adoptSession(sessionId: string): Promise<SessionHandle> {
    // List and detail requests can race to attach the same terminal after an outage.
    const pending = this.pendingAdoptions.get(sessionId);
    if (pending) return pending;
    const adoption = this.attachSession(sessionId);
    this.pendingAdoptions.set(sessionId, adoption);
    try {
      return await adoption;
    } finally {
      this.pendingAdoptions.delete(sessionId);
    }
  }

  private async attachSession(sessionId: string): Promise<SessionHandle> {
    if (this.pendingLaunches.has(sessionId)) throw new Error("This session is still starting.");
    // Already managed — return existing handle
    const existing = this.sessions.get(sessionId);
    if (existing) {
      return this.toHandle(existing);
    }

    // Load from DB
    const dbSession = this.db.getSession(sessionId);
    if (!dbSession) {
      throw new SessionNotFoundError(sessionId);
    }

    this.checkDirectoryAvailable(dbSession.cwd);
    const providerDefinition = getProviderDefinition(dbSession.provider);
    if (
      providerDefinition.runtime !== "tmux" ||
      !providerDefinition.capabilities.supportsTmuxAdoption
    ) {
      throw new Error(
        `Cannot adopt provider ${dbSession.provider} (runtime: ${providerDefinition.runtime})`
      );
    }

    const tmuxName = `codepiper-${sessionId}`;
    // Create TmuxSession that attaches to the existing tmux
    const sessionProcess = new TmuxSession({
      sessionName: tmuxName,
      command: [], // Not needed — session already running
      cwd: dbSession.cwd,
      env: {},
      cols: dbSession.ptyCols || 120,
      rows: dbSession.ptyRows || 30,
      onData: (data, cursor) => this.handlePtyData(sessionId, data, cursor),
      onExit: (exitCode, signal) => this.handlePtyExit(sessionId, exitCode, signal),
      onModeChange: (mode) => this.handleModeChange(sessionId, mode),
    });

    let session: ManagedSession;
    try {
      await sessionProcess.adopt();
      // A hook may have updated the prompt or transcript while tmux was responding.
      const current = this.db.getSession(sessionId);
      if (!current || current.createdAt.getTime() !== dbSession.createdAt.getTime()) {
        throw new SessionNotFoundError(sessionId);
      }
      if (
        !ACTIVE_SESSION_STATUSES.includes(current.status) &&
        (current.status !== dbSession.status ||
          current.updatedAt.getTime() !== dbSession.updatedAt.getTime())
      ) {
        sessionProcess.detach();
        return current;
      }
      const status =
        current.status === "NEEDS_INPUT" || current.status === "NEEDS_PERMISSION"
          ? current.status
          : "RUNNING";
      session = {
        ...current,
        status,
        updatedAt: new Date(),
        pid: sessionProcess.pid ?? current.pid,
        process: sessionProcess,
      };
      this.db.updateSession(sessionId, { status });
      this.sessions.set(sessionId, session);
    } catch (error) {
      sessionProcess.detach();
      if (error instanceof TmuxSessionMissingError) this.markMissingSessionStopped(dbSession);
      throw error;
    }

    // Broadcast status update
    if (this.wsManager) {
      this.wsManager.broadcastSessionChange({
        type: "session_updated",
        session: this.toHandle(session),
      } as any);
    }

    // Resume transcript tailer if path is known
    if (session.transcriptPath) {
      try {
        await this.startTranscriptTailer(sessionId, session.transcriptPath, this.db, this.eventBus);
      } catch {
        // Transcript resumption is best-effort
      }
    }

    console.log(`Adopted orphaned session ${sessionId} (tmux: ${tmuxName})`);
    return this.toHandle(session);
  }

  listSessions(): SessionHandle[] {
    return Array.from(this.sessions.values()).map((s) => this.toHandle(s));
  }

  async getSessionOutput(sessionId: string): Promise<string> {
    const session = this.requireSession(sessionId);
    if (session.process instanceof TmuxSession) {
      session.process.ensurePolling();
      return await session.process.captureVisiblePane();
    }
    return "";
  }

  async resizeSession(sessionId: string, cols: number, rows: number): Promise<void> {
    const session = this.requireSession(sessionId);
    if ("resize" in session.process && typeof session.process.resize === "function") {
      await session.process.resize(cols, rows);
    }
  }

  private checkDirectoryAvailable(cwd: string) {
    for (const root of this.removingWorktrees) {
      if (usesCheckout(cwd, root)) throw new Error("This working directory is being removed.");
    }
  }

  private checkoutInUse(root: string, ownerId: string) {
    const directories = new Set(this.pendingLaunches.values());
    for (const id of this.pendingAdoptions.keys()) {
      if (id === ownerId) continue;
      const saved = this.db.getSession(id);
      if (saved) directories.add(saved.cwd);
    }
    for (const other of [...this.sessions.values(), ...listActiveDbSessions(this.db)]) {
      if (other.id === ownerId) continue;
      directories.add(other.cwd);
      const source = other.metadata?.worktree;
      if (isObjectRecord(source) && typeof source.repoRoot === "string")
        directories.add(source.repoRoot);
    }
    for (const cwd of directories) {
      if (usesCheckout(cwd, root)) return true;
    }
    return false;
  }

  private async releaseCleanWorktree(session: ManagedSession): Promise<void> {
    const info = session.metadata?.worktree;
    if (!isObjectRecord(info) || info.keep || session.metadata?.parallel) return;
    if (typeof info.repoRoot !== "string" || typeof info.worktreePath !== "string") return;
    if (info.worktreePath !== GitUtils.getWorktreePath(info.repoRoot, session.id)) return;
    try {
      await verifySessionWorktree(session);
      if (await GitUtils.hasWorktreeFiles(info.worktreePath)) return;
      // New launches register before their first await. Reserve the directory
      // between the last synchronous check and Git finishing removal.
      const root = fs.realpathSync(info.worktreePath);
      if (this.checkoutInUse(root, session.id)) return;
      this.removingWorktrees.add(root);
      try {
        await GitUtils.removeWorktree(info.repoRoot, info.worktreePath);
      } finally {
        this.removingWorktrees.delete(root);
      }
    } catch {
      console.warn(
        `Worktree preserved for session ${session.id}. Check it with git worktree list.`
      );
    }
  }

  stopSession(sessionId: string): Promise<void> {
    return this.terminate(sessionId, "SIGTERM");
  }

  killSession(sessionId: string): Promise<void> {
    return this.terminate(sessionId, "SIGKILL");
  }

  private async terminate(sessionId: string, signal: "SIGTERM" | "SIGKILL") {
    const pending = this.terminations.get(sessionId);
    if (pending) return pending;
    const session = this.requireSession(sessionId);
    // Claim cleanup before a synchronous process exit callback can run.
    const task = Promise.resolve().then(() => this.closeSession(session, signal));
    this.terminations.set(sessionId, task);
    try {
      await task;
    } finally {
      this.terminations.delete(sessionId);
    }
  }

  private async closeSession(session: ManagedSession, signal: "SIGTERM" | "SIGKILL") {
    const { id, process } = session;
    if (!process.closed) {
      if (signal === "SIGTERM") {
        try {
          process.write("\x04");
        } catch {
          // The terminal can reject input and still accept a stop request.
        }
      }
      await process.kill(signal);
    }

    // A failed kill may leave a process writing into its worktree. Nothing
    // below can run until the runtime has confirmed termination.
    this.db.updateSession(id, { status: "STOPPED" });
    this.updateSessionStatus(id, "STOPPED");
    await this.releaseCleanWorktree(session);
    await this.cleanupExitedSession(id);
  }

  async stopAll(): Promise<void> {
    const stopPromises = Array.from(this.sessions.keys()).map(async (sessionId) => {
      try {
        await this.stopSession(sessionId);
      } catch {
        // Ignore errors, continue stopping others
      }
    });

    await Promise.all(stopPromises);
  }

  /**
   * Detach from all managed sessions without killing them.
   * Stops tailers and saves transcript offsets, clears in-memory state,
   * but leaves tmux sessions alive and their stored status unchanged.
   * Used for graceful daemon restart with session preservation.
   */
  async detachAll(): Promise<void> {
    const detachPromises = Array.from(this.sessions.keys()).map(async (sessionId) => {
      try {
        await this.stopTranscriptTailer(sessionId);

        const session = this.sessions.get(sessionId);
        if (session?.process instanceof TmuxSession) {
          session.process.detach();
        }
      } catch {
        // Ignore errors, continue detaching others
      }
    });

    await Promise.all(detachPromises);
    if (this.wsManager) {
      for (const sessionId of this.sessions.keys()) {
        this.wsManager.clearPtySequence(sessionId);
      }
    }
    this.inputQueueBySession.clear();
    this.sessions.clear();
  }

  async sendText(sessionId: string, text: string): Promise<void> {
    await this.enqueueInputOperation(sessionId, async () => {
      const session = this.requireSession(sessionId);

      if (session.process.closed) {
        throw new Error(`Session ${sessionId} is closed`);
      }

      // Auto-exit scroll/search mode so typing goes to the live session
      await this.autoExitScrollMode(session);

      try {
        session.process.write(text);
        if (session.process instanceof TmuxSession) await session.process.flush();
        session.updatedAt = new Date();
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error);
        throw new Error(`Failed to send text to session ${sessionId}: ${errorMsg}`);
      }
    });
  }

  flushWrites(sessionId: string): void {
    const session = this.requireSession(sessionId);

    // Flush pending writes if the session supports it (TmuxSession)
    if ("flush" in session.process && typeof session.process.flush === "function") {
      session.process.flush();
    }
  }

  async sendKeys(sessionId: string, keys: string[]): Promise<void> {
    await this.enqueueInputOperation(sessionId, async () => {
      const session = this.requireSession(sessionId);

      if (session.process.closed) {
        throw new Error(`Session ${sessionId} is closed`);
      }

      // Auto-exit scroll/search mode so keys go to the live session
      await this.autoExitScrollMode(session);

      try {
        // For TmuxSession, use sendKey() for special keys
        if ("sendKey" in session.process && typeof session.process.sendKey === "function") {
          for (const key of keys) {
            const normalized = key.trim().toLowerCase();
            // Map common key names to tmux key names
            const tmuxKey = this.mapToTmuxKey(normalized);
            await session.process.sendKey(tmuxKey);
          }
        } else {
          // For PTYProcess, use write() with control sequences
          for (const key of keys) {
            const normalized = key.trim().toLowerCase();
            session.process.write(this.mapToPtyKeySequence(normalized));
          }
        }
        session.updatedAt = new Date();
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error);
        throw new Error(`Failed to send keys to session ${sessionId}: ${errorMsg}`);
      }
    });
  }

  private enqueueInputOperation(sessionId: string, operation: () => Promise<void>): Promise<void> {
    const current = this.inputQueueBySession.get(sessionId) ?? Promise.resolve();
    const next = current.catch(() => undefined).then(operation);

    const tracked = next.finally(() => {
      if (this.inputQueueBySession.get(sessionId) === tracked) {
        this.inputQueueBySession.delete(sessionId);
      }
    });

    this.inputQueueBySession.set(sessionId, tracked);
    return tracked;
  }

  private mapToTmuxKey(key: string): string {
    const special = TMUX_SPECIAL_KEY_MAP[key];
    if (special) {
      return special;
    }

    if (key.startsWith("ctrl+")) {
      return this.mapModifierToTmuxKey("C", key.slice(5));
    }
    if (key.startsWith("alt+")) {
      return this.mapModifierToTmuxKey("M", key.slice(4));
    }

    return key;
  }

  private mapModifierToTmuxKey(prefix: "C" | "M", rawToken: string): string {
    const token = rawToken.trim().toLowerCase();
    if (!token) {
      return `${prefix}-${rawToken}`;
    }

    if (token === "space") {
      return `${prefix}-Space`;
    }
    if (token.length === 1) {
      return `${prefix}-${token}`;
    }

    const named = TMUX_SPECIAL_KEY_MAP[token];
    if (named) {
      return `${prefix}-${named}`;
    }

    return `${prefix}-${rawToken}`;
  }

  private mapToPtyKeySequence(key: string): string {
    const special = PTY_SPECIAL_KEY_SEQUENCES[key];
    if (special) {
      return special;
    }

    if (key.startsWith("ctrl+")) {
      const ctrlToken = key.slice(5).trim().toLowerCase();
      const ctrlSequence = resolveCtrlSequence(ctrlToken);
      if (ctrlSequence) {
        return ctrlSequence;
      }
    }

    if (key.startsWith("alt+")) {
      const altToken = key.slice(4).trim().toLowerCase();
      const altSequence = resolveAltSequence(altToken);
      if (altSequence) {
        return `\x1b${altSequence}`;
      }
    }

    return key;
  }

  // --- Terminal mode methods (delegated to TmuxSession) ---

  private requireTmuxSession(sessionId: string): TmuxSession {
    const session = this.requireSession(sessionId);
    if (!(session.process instanceof TmuxSession)) {
      throw new Error("Terminal modes are only supported for tmux sessions");
    }
    return session.process;
  }

  private async autoExitScrollMode(session: ManagedSession): Promise<void> {
    if (session.process instanceof TmuxSession && session.process.mode !== "interactive") {
      await session.process.exitScrollMode();
    }
  }

  getTerminalMode(sessionId: string): TerminalMode {
    return this.requireTmuxSession(sessionId).mode;
  }

  async getTerminalInfo(sessionId: string): Promise<TerminalInfo> {
    return this.requireTmuxSession(sessionId).getTerminalInfo();
  }

  async enterScrollMode(sessionId: string): Promise<void> {
    await this.requireTmuxSession(sessionId).enterScrollMode();
  }

  async exitScrollMode(sessionId: string): Promise<void> {
    await this.requireTmuxSession(sessionId).exitScrollMode();
  }

  async scrollTerminal(
    sessionId: string,
    direction: "up" | "down",
    options?: { lines?: number; page?: boolean }
  ): Promise<void> {
    const tmux = this.requireTmuxSession(sessionId);
    if (options?.page) {
      await tmux.scrollPage(direction);
    } else {
      await tmux.scroll(direction, options?.lines ?? 1);
    }
  }

  async scrollToEdge(sessionId: string, edge: "top" | "bottom"): Promise<void> {
    await this.requireTmuxSession(sessionId).scrollToEdge(edge);
  }

  async searchTerminal(sessionId: string, query: string): Promise<void> {
    await this.requireTmuxSession(sessionId).searchBackward(query);
  }

  async searchNext(sessionId: string): Promise<void> {
    await this.requireTmuxSession(sessionId).searchNext();
  }

  async searchPrevious(sessionId: string): Promise<void> {
    await this.requireTmuxSession(sessionId).searchPrevious();
  }

  /**
   * Switch model for a session (claude-code only)
   * Uses the /model slash command
   */
  async switchModel(sessionId: string, model: string): Promise<void> {
    const session = this.requireSession(sessionId);

    const capabilities = getProviderDefinition(session.provider).capabilities;
    if (!capabilities.supportsModelSwitch) {
      throw new Error(`Model switching is not supported for provider ${session.provider}`);
    }

    if (session.process.closed) {
      throw new Error(`Session ${sessionId} is closed`);
    }

    try {
      // Send /model command
      const command = `/model ${model}\r`;
      session.process.write(command);

      // Update metadata to track current model
      session.metadata = {
        ...session.metadata,
        currentModel: model,
      };
      session.updatedAt = new Date();

      // Update database
      this.db.updateSession(sessionId, {
        metadata: session.metadata,
      });

      // Record model switch in database
      this.db.insertModelSwitch({
        sessionId,
        fromModel: session.metadata?.previousModel as string | undefined,
        toModel: model,
        reason: "Manual model switch via API",
      });

      // Update previous model for next switch
      session.metadata.previousModel = model;
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to switch model for session ${sessionId}: ${errorMsg}`);
    }
  }

  /**
   * Get current model for a session
   */
  getCurrentModel(sessionId: string): string | undefined {
    const session = this.requireSession(sessionId);
    return session.metadata?.currentModel as string | undefined;
  }

  updateSessionStatus(sessionId: string, status: SessionStatus): void {
    const session = this.requireSession(sessionId);
    if (session.status === status) return;
    session.status = status;
    session.updatedAt = new Date();
    this.wsManager?.broadcastSessionChange({
      type: "session_updated",
      session: this.toHandle(session),
    });
  }

  updateSessionMetadata(
    sessionId: string,
    updates: { transcriptPath?: string; [key: string]: any }
  ): void {
    const session = this.requireSession(sessionId);

    if (updates.transcriptPath !== undefined) {
      session.transcriptPath = updates.transcriptPath;
    }

    const { transcriptPath, ...metadataUpdates } = updates;
    if (Object.keys(metadataUpdates).length > 0) {
      session.metadata = { ...session.metadata, ...metadataUpdates };
    }

    session.updatedAt = new Date();
  }

  setSessionCustomName(sessionId: string, customName: string | null): SessionHandle {
    const session = this.requireSession(sessionId);
    const currentMetadata = (session.metadata ?? {}) as SessionMetadataShape;
    const currentUi = isObjectRecord(currentMetadata.ui) ? currentMetadata.ui : {};
    const nextUi = { ...currentUi };

    if (customName) {
      nextUi.customName = customName;
    } else {
      delete nextUi.customName;
    }

    const nextMetadata: SessionMetadataShape = { ...currentMetadata };
    if (Object.keys(nextUi).length > 0) {
      nextMetadata.ui = nextUi;
    } else {
      delete nextMetadata.ui;
    }

    const persistedMetadata = Object.keys(nextMetadata).length > 0 ? nextMetadata : {};
    session.metadata = persistedMetadata;
    session.updatedAt = new Date();
    this.db.updateSession(sessionId, { metadata: persistedMetadata });

    if (this.wsManager) {
      this.wsManager.broadcastSessionChange({
        type: "session_updated",
        session: this.toHandle(session),
      } as any);
    }

    return this.toHandle(session);
  }

  captureClaudeFork(sessionId: string, data: Record<string, unknown>) {
    const session = this.sessions.get(sessionId);
    if (session?.provider !== "claude-code" || data.source !== "resume") return;
    const parent = forkSource(session);
    const child = data.session_id;
    const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
    if (!(parent && uuid.test(parent)) || typeof child !== "string" || !uuid.test(child)) return;
    if (child.toLowerCase() === parent.toLowerCase() || (data.cwd && data.cwd !== session.cwd))
      return;
    this.recordProviderSession(session, {
      id: child,
      mode: "resume",
      source: "claude-session-start",
    });
  }

  async setTranscriptPath(
    sessionId: string,
    transcriptPath: string,
    db: Database,
    eventBus: EventBus
  ): Promise<void> {
    const session = this.requireSession(sessionId);

    await this.startTranscriptTailer(sessionId, transcriptPath, db, eventBus);
    session.transcriptPath = transcriptPath;
    session.updatedAt = new Date();
  }

  hasActiveTailer(sessionId: string): boolean {
    return this.tailers.has(sessionId);
  }

  // --- Private helpers ---

  private requireSession(sessionId: string): ManagedSession {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new SessionNotFoundError(sessionId);
    }
    return session;
  }

  private toHandle(session: ManagedSession): SessionHandle {
    const { process: _, ...handle } = session;
    return handle;
  }

  private async startTranscriptTailer(
    sessionId: string,
    transcriptPath: string,
    db: Database,
    eventBus: EventBus
  ): Promise<void> {
    const { byteOffset, lastLineHash } = db.getTranscriptOffset(sessionId, transcriptPath);
    const checkpoint = (offset: number, hash: string) =>
      db.updateTranscriptOffset(sessionId, transcriptPath, {
        byteOffset: offset,
        lastLineHash: hash,
      });

    const ingest = db.db.transaction((lines: readonly string[], offset: number, hash: string) => {
      const events = [];
      for (const line of lines) {
        const event = this.persistTranscriptLine(sessionId, line, db);
        if (event) events.push(event);
      }
      checkpoint(offset, hash);
      return events;
    });

    const tailer = new TranscriptTailer({
      sessionId,
      transcriptPath,
      initialOffset: byteOffset,
      initialHash: lastLineHash,
      onReset: checkpoint,
      onBatch: (lines, offset, hash) => {
        const events = ingest(lines, offset, hash);
        for (const event of events) eventBus.emit("session:event", event);
      },
      onError: () => {
        console.error(
          `Transcript read or commit failed for session ${sessionId}. The last committed offset was retained.`
        );
      },
    });
    // Keep a working reader if preparation fails. For the same path the new reader
    // drains from the checkpoint we just loaded, so the old one must not advance it.
    const previous = this.tailers.get(sessionId);
    if (previous) void previous.stop(previous.path !== transcriptPath);
    this.tailers.set(sessionId, tailer);
    await tailer.start();
  }

  async stopTranscriptTailer(sessionId: string): Promise<void> {
    const tailer = this.tailers.get(sessionId);
    this.tailers.delete(sessionId);
    await tailer?.stop();
  }

  private persistTranscriptLine(sessionId: string, line: string, db: Database) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line);
    } catch {
      // A malformed but complete record must not block later records. Never log the line.
      console.warn(`Skipping malformed transcript record for session ${sessionId}`);
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;

    const type = typeof parsed.type === "string" && parsed.type ? parsed.type : "unknown";
    const timestamp = new Date();
    const record = { sessionId, source: "transcript" as const, type, timestamp, payload: parsed };
    const id = db.insertEvent(record);

    const message = parsed.message;
    if (type === "assistant" && message && typeof message === "object" && "usage" in message) {
      const usage = message.usage;
      if (usage && typeof usage === "object") {
        const tokens = (name: string) => {
          const value = (usage as Record<string, unknown>)[name];
          return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
        };
        const promptTokens = tokens("input_tokens");
        const completionTokens = tokens("output_tokens");
        const cacheCreationInputTokens = tokens("cache_creation_input_tokens");
        const cacheReadInputTokens = tokens("cache_read_input_tokens");
        db.insertTokenUsage({
          sessionId,
          eventId: id,
          timestamp,
          model:
            "model" in message && typeof message.model === "string" ? message.model : "unknown",
          promptTokens,
          completionTokens,
          cacheCreationInputTokens,
          cacheReadInputTokens,
          totalTokens:
            promptTokens + completionTokens + cacheCreationInputTokens + cacheReadInputTokens,
        });
      }
    }
    return { id, ...record };
  }

  private cleanupImageDir(sessionId: string): void {
    const imageDir = this.getImageDir(sessionId);
    try {
      if (fs.existsSync(imageDir)) {
        fs.rmSync(imageDir, { recursive: true, force: true });
      }
    } catch (err) {
      console.warn(`Image dir cleanup failed for session ${sessionId}:`, err);
    }
  }

  private cleanupSessionSecretFiles(sessionId: string): void {
    const runtimeDir = this.getSessionRuntimeDir(sessionId);
    const filesToRemove = [
      `${sessionId}.json`,
      `${sessionId}.hook-forward.sh`,
      `${sessionId}.statusline-forward.sh`,
    ];

    for (const fileName of filesToRemove) {
      const filePath = path.join(runtimeDir, fileName);
      try {
        if (fs.existsSync(filePath)) {
          fs.rmSync(filePath, { force: true });
        }
      } catch (err) {
        console.warn(`Overlay cleanup failed for session ${sessionId} (${fileName}):`, err);
      }
    }
  }

  private isExpectedClosedDbError(error: unknown): boolean {
    if (!(error instanceof Error)) {
      return false;
    }
    return error.message.toLowerCase().includes("closed database");
  }

  private handlePtyData(sessionId: string, data: string, cursor?: TerminalCursor): void {
    const session = this.sessions.get(sessionId);

    // Update session status on first output
    if (session && session.status === "STARTING") {
      session.status = "RUNNING";
      session.updatedAt = new Date();
      try {
        this.db.updateSession(sessionId, { status: "RUNNING" });
      } catch (error) {
        // Session callbacks may race with daemon shutdown/db close.
        if (!this.isExpectedClosedDbError(error)) {
          console.warn(`Failed to persist RUNNING status for session ${sessionId}:`, error);
        }
      }

      // Broadcast status change to WebSocket subscribers
      if (this.wsManager) {
        this.wsManager.broadcastSessionChange({
          type: "session_updated",
          session: this.toHandle(session),
        } as any);
      }
    }

    this.maybeCaptureCodexProviderSessionIdFromOutput(sessionId, data);

    // Broadcast PTY/Tmux output to WebSocket subscribers
    if (this.wsManager) {
      if (cursor) {
        this.wsManager.broadcastPtyData(sessionId, data, cursor);
      } else {
        this.wsManager.broadcastPtyData(sessionId, data);
      }
    }
  }

  private handleModeChange(sessionId: string, mode: TerminalMode): void {
    if (this.wsManager) {
      this.wsManager.broadcastSessionEvent(sessionId, {
        type: "terminal_mode_change",
        sessionId,
        mode,
        timestamp: new Date().toISOString(),
      });
    }
  }

  private handlePtyExit(sessionId: string, exitCode: number, _signal: string | null): void {
    if (this.terminations.has(sessionId)) return;
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }

    const newStatus = exitCode === 0 ? "STOPPED" : "CRASHED";
    session.status = newStatus;
    session.updatedAt = new Date();
    try {
      this.db.updateSession(sessionId, { status: newStatus });
    } catch (error) {
      if (!this.isExpectedClosedDbError(error)) {
        console.warn(`Failed to persist exit status for session ${sessionId}:`, error);
      }
    }

    // Broadcast status change to WebSocket subscribers
    if (this.wsManager) {
      this.wsManager.broadcastSessionChange({
        type: "session_updated",
        session: this.toHandle(session),
      } as any);
    }

    // Natural exits can happen outside explicit stop/kill paths.
    // Ensure per-session resources are cleaned up and in-memory state is released.
    void this.cleanupExitedSession(sessionId).catch((error) => {
      console.warn(`Session exit cleanup failed for ${sessionId}:`, error);
    });
  }

  private async cleanupExitedSession(sessionId: string): Promise<void> {
    // Session may already be cleaned up by stop/kill concurrent path.
    if (!this.sessions.has(sessionId)) {
      return;
    }

    await this.stopTranscriptTailer(sessionId);
    this.cleanupSessionSecretFiles(sessionId);
    this.cleanupImageDir(sessionId);
    this.wsManager?.clearPtySequence(sessionId);
    this.inputQueueBySession.delete(sessionId);
    this.codexBannerBufferBySession.delete(sessionId);
    this.sessions.delete(sessionId);
  }

  private maybeCaptureCodexProviderSessionIdFromOutput(sessionId: string, data: string): void {
    const session = this.sessions.get(sessionId);
    if (session?.provider !== "codex") {
      return;
    }

    const currentMetadata = (session.metadata ?? {}) as SessionMetadataShape;
    if (currentMetadata.providerSession?.mode === "fork" || resumeTarget(session)) {
      this.codexBannerBufferBySession.delete(sessionId);
      return;
    }

    const stripped = stripVTControlCharacters(data);
    const prior = this.codexBannerBufferBySession.get(sessionId) ?? "";
    const combined = `${prior}${stripped}`;
    const match = combined.match(CODEX_SESSION_BANNER_REGEX);
    if (!match) {
      this.codexBannerBufferBySession.set(
        sessionId,
        combined.slice(-CODEX_SESSION_BANNER_BUFFER_BYTES)
      );
      return;
    }

    this.codexBannerBufferBySession.delete(sessionId);
    this.recordProviderSession(session, {
      id: match[1],
      mode: "resume",
      source: "codex-session-configured-banner",
    });
  }

  private recordProviderSession(session: ManagedSession, providerSession: ProviderSession) {
    const metadata = { ...session.metadata, providerSession };
    try {
      this.db.updateSession(session.id, { metadata });
    } catch (error) {
      if (!this.isExpectedClosedDbError(error)) {
        console.warn(`Failed to persist provider session id for ${session.id}:`, error);
      }
      return;
    }
    session.metadata = metadata;
    session.updatedAt = new Date();
    if (this.wsManager) {
      this.wsManager.broadcastSessionChange({
        type: "session_updated",
        session: this.toHandle(session),
      } as any);
    }
  }
}
