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
  SessionActivity,
  SessionHandle,
  SessionStatus,
} from "../../../core";
import { isRecord, SessionNotFoundError } from "../../../core";
import {
  CLAUDE_EFFORTS,
  type LaunchModel,
  launchModelFields,
  splitModelArgs,
} from "../../../core/src/launchModel";
import type { ParallelSlot } from "../../../core/src/parallel";
import { forkSource, type ProviderSession, resumeTarget } from "../../../core/src/providerSession";
import { getSessionDisplayName, withSessionCustomName } from "../../../core/src/sessionLibrary";
import type { WebSocketManager } from "../api/ws";
import type { Database } from "../db/db";
import { inActiveWorkflow } from "../db/retention";
import { GitUtils } from "../git/gitUtils";
import { prepareResumeCheckout, verifySessionWorktree } from "../git/worktreeIdentity";
import { notifySession } from "../notifications/sessionNotification";
import { getProviderDefinition, getProviderLaunchError } from "../providers/registry";
import type { ProviderCapabilities, ProviderResumeTarget } from "../providers/types";
import {
  type ClaudeEvent,
  type ClaudeTurn,
  followTurn,
  observe,
  readClaudeState,
} from "./claudeTurn";
import { ACTIVE_SESSION_STATUSES, listActiveDbSessions } from "./sessionRecovery";
import {
  type TerminalCursor,
  type TerminalInfo,
  type TerminalMode,
  type TerminalScreen,
  TmuxSession,
} from "./tmuxSession";
import {
  findTmuxPane,
  hasTmuxSession,
  listTmuxPanes,
  TmuxSessionMissingError,
  TmuxUnavailableError,
} from "./tmuxSessionProbe";
import { TranscriptTailer } from "./transcriptTailer";
import { transcriptTime, transcriptUsage } from "./transcriptUsage";

export interface CreateSessionOptions extends LaunchModel {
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
  /** Internal: stop the live terminal of this session once nothing else can refuse the launch. */
  restart?: boolean;
  /** Internal: the choice to keep on record when the conversation itself already has it. */
  requested?: LaunchModel;
  worktree?: {
    branch: string;
    createBranch: boolean;
    startPoint?: string;
    keep?: boolean;
  };
  parallel?: ParallelSlot;
}

export interface ResumeOptions extends LaunchModel {
  restart?: boolean;
}

interface LaunchMetadata extends LaunchModel {
  args: string[];
  billingMode: BillingMode;
  envSetIds: string[];
  /** A launch got variables that are not saved. They can give Claude another home. */
  ownEnv?: true;
}

interface SessionMetadataShape extends Record<string, unknown> {
  launch?: LaunchMetadata;
  providerSession?: ProviderSession;
  ui?: Record<string, unknown>;
  security?: {
    dangerousMode?: boolean;
    codexHostAccessProfileEnabled?: boolean;
  };
  worktree?: Record<string, unknown>;
  parallel?: ParallelSlot;
  /** Claude has moved conversations of this session to its own background. */
  claudeJobs?: true;
}

function usesCheckout(cwd: string, root: string): boolean {
  const inside = (directory: string) => directory === root || directory.startsWith(root + path.sep);
  return inside(path.resolve(cwd)) || inside(fs.realpathSync(cwd));
}

/** A provider reports the real path of a folder that a person opened through a link. */
function sameDirectory(one: unknown, other: string): boolean {
  if (one === other) return true;
  try {
    return typeof one === "string" && fs.realpathSync(one) === fs.realpathSync(other);
  } catch {
    return false;
  }
}

interface ManagedSession extends SessionHandle {
  process: TmuxSession;
  /** Variables given at the launch. They can be secret, so they are never saved or sent. */
  env?: CreateSessionOptions["env"];
  /** The current permission question has been on screen. */
  questionSeen?: boolean;
  waitingSince?: Date;
  turn?: ClaudeTurn;
}

function activityOf(session: ManagedSession): SessionActivity | undefined {
  const { status, turn, createdAt, updatedAt, waitingSince = updatedAt } = session;
  if (!ACTIVE_SESSION_STATUSES.includes(status)) return;
  if (status === "NEEDS_PERMISSION") return { state: "waiting", since: waitingSince.toISOString() };
  return {
    state: turn?.state ?? "unknown",
    since: (turn?.since ?? createdAt).toISOString(),
  };
}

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

/** Maximum number of concurrent active sessions to prevent resource exhaustion */
const MAX_CONCURRENT_SESSIONS = 50;
/** A busy computer can need this long to start a CLI and its first hook. */
const INPUT_READY_MS = 60_000;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
/** Marks a conversation that a background job of Claude runs, before the name of that job. */
const BACKGROUND_JOB = "claude-background:";
const backgroundJob = (source?: string) => source?.split(BACKGROUND_JOB)[1];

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
  return (
    isRecord(metadata) && isRecord(metadata.security) && metadata.security.dangerousMode === true
  );
}

export class PromptBlockedError extends Error {
  constructor(
    readonly textDelivered: boolean,
    reason = "a question or a menu opened before Enter"
  ) {
    super(
      textDelivered
        ? `The text reached the terminal, but ${reason}. Look at the terminal before you send anything else.`
        : "The terminal shows a question or a menu. Answer or close it in the terminal, then send this message."
    );
  }
}

function inputError(action: string, id: string, error: unknown) {
  const detail =
    error instanceof TmuxUnavailableError
      ? "tmux gave no answer. The input can still arrive, so look at the terminal before you send it again."
      : error instanceof Error
        ? error.message
        : String(error);
  return new Error(`Failed to ${action} to session ${id}: ${detail}`);
}

/** The saved history still belongs to something that can write to it. */
export class SessionInUseError extends Error {}

/** A pane that a person opened beside the agent keeps the tmux session after the agent has ended. */
async function openTerminalReason(id: string) {
  const name = `codepiper-${id}`;
  return (await findTmuxPane(name)) === undefined
    ? `The agent has ended, but another pane keeps its tmux session open. Close it with: tmux kill-session -t '=${name}'`
    : "The terminal is still running. Recover it, then stop it first.";
}

export class SessionManager {
  private readonly socketPath: string;
  private sessions = new Map<string, ManagedSession>();
  private readonly pendingLaunches = new Map<string, { cwd: string; ended: Promise<void> }>();
  private readonly removingWorktrees = new Set<string>();
  private readonly terminations = new Map<string, Promise<string | undefined>>();
  private readonly pendingAdoptions = new Map<string, Promise<SessionHandle>>();
  private tailers = new Map<string, TranscriptTailer>();
  private inputQueueBySession = new Map<string, Promise<void>>();
  private codexBannerBufferBySession = new Map<string, string>();
  private readonly watchers = new Map<string, number>();
  private idleTimer?: Timer;
  private checkingIdle = false;
  private idleUnreachable = false;
  private db: Database;
  private eventBus: EventBus;
  private wsManager?: WebSocketManager;

  /**
   * Root directory for per-session runtime files.
   */
  getSessionsRootDir(): string {
    return `${getHomeDir()}/.codepiper/sessions`;
  }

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

  canStart(count: number): boolean {
    return this.sessions.size + this.pendingLaunches.size + count <= MAX_CONCURRENT_SESSIONS;
  }

  async createSession(options: CreateSessionOptions): Promise<SessionHandle> {
    if (!this.canStart(options.restart ? 0 : 1)) {
      throw new Error(
        `Maximum concurrent sessions (${MAX_CONCURRENT_SESSIONS}) reached. Stop an existing session first.`
      );
    }
    const sessionId = options.sessionIdOverride ?? crypto.randomUUID();
    if (
      this.pendingLaunches.has(sessionId) ||
      this.pendingAdoptions.has(sessionId) ||
      (this.sessions.has(sessionId) && !options.restart)
    ) {
      throw new Error("This session is already starting or running.");
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    this.pendingLaunches.set(sessionId, { cwd: options.cwd, ended: promise });
    try {
      return await this.launchSession(options, sessionId);
    } finally {
      this.pendingLaunches.delete(sessionId);
      resolve();
    }
  }

  /** Wait until a session that is starting is saved, or its launch has failed. */
  async launched(sessionId: string) {
    await this.pendingLaunches.get(sessionId)?.ended;
  }

  /** Everything a program of this session may see. Later values win. */
  private sessionEnvironment({
    env = {},
    envSetIds = [],
    billingMode,
  }: Pick<CreateSessionOptions, "env" | "envSetIds" | "billingMode">) {
    const result: Record<string, string> = {};
    const add = (key: string, value = process.env[key]) => {
      if (value !== undefined) result[key] = value;
    };
    for (const key of SAFE_INHERITED_ENV_KEYS) add(key);
    // For Git over SSH.
    if (this.db.getDaemonSettings().forwardSshAuthSock) {
      if (process.env.SSH_AUTH_SOCK) add("SSH_AUTH_SOCK");
      if (process.env.SSH_AGENT_PID) add("SSH_AGENT_PID");
    }
    for (const [key, value] of Object.entries(env)) if (value !== undefined) result[key] = value;
    for (const id of envSetIds) Object.assign(result, this.db.decryptEnvSetVars(id));
    // Last, because no env set may bring the key back into a subscription session.
    if (billingMode !== "api") delete result.ANTHROPIC_API_KEY;
    else if (!result.ANTHROPIC_API_KEY && process.env.ANTHROPIC_API_KEY) add("ANTHROPIC_API_KEY");
    // Claude refuses to start inside another Claude.
    delete result.CLAUDECODE;
    return result;
  }

  /** Runs a command of Claude that ends by itself. Undefined when it fails. */
  private async askClaude(session: ManagedSession, ...args: string[]) {
    const { launch }: SessionMetadataShape = session.metadata ?? {};
    try {
      const command = Bun.spawn(["claude", ...args], {
        cwd: session.cwd,
        env: this.sessionEnvironment({ ...launch, env: session.env }),
        stdin: "ignore",
        stderr: "ignore",
        timeout: 10_000,
        killSignal: "SIGKILL",
      });
      const output = new Response(command.stdout).text();
      if ((await command.exited) !== 0) return;
      // Claude can leave a process of its own behind, which would hold the pipe.
      return (await Promise.race([output, Bun.sleep(1000)])) ?? "";
    } catch {
      // Claude or an environment set is gone.
    }
  }

  /** The jobs in Claude's own background. Undefined when it does not list them. */
  private async claudeJobs(session: ManagedSession) {
    // Without the variables of the launch, this can be the list of another home.
    const { launch }: SessionMetadataShape = session.metadata ?? {};
    if (launch?.ownEnv && !session.env) return;
    try {
      const listed = JSON.parse((await this.askClaude(session, "agents", "--json")) ?? "");
      if (Array.isArray(listed)) return listed as { id: string; cwd: string }[];
    } catch {
      // Claude is missing, or too old for this list.
    }
  }

  /**
   * Jobs go on without a terminal, and one of any session can work in this folder. So ask Claude:
   * its hook can come after Stop, or have named another session.
   */
  private async claudeJobsUse(session: ManagedSession, root: string): Promise<boolean> {
    const jobs = await this.claudeJobs(session);
    if (!jobs) return session.metadata?.claudeJobs === true;
    return jobs.some(({ cwd }) => fs.existsSync(cwd) && usesCheckout(cwd, root));
  }

  /** True also for a job that a person has removed from Claude's list. */
  private async endClaudeJob(session: ManagedSession, job: string): Promise<boolean> {
    if ((await this.askClaude(session, "stop", job)) !== undefined) return true;
    return (await this.claudeJobs(session))?.every(({ id }) => id !== job) === true;
  }

  private async launchSession(
    options: CreateSessionOptions,
    sessionId: string
  ): Promise<SessionHandle> {
    const { provider, cwd, args = [], providerResume, reuseExistingRecord } = options;
    const dangerousMode = options.dangerousMode === true;
    const providerDefinition = getProviderDefinition(provider);
    const launchError = getProviderLaunchError(providerDefinition, options);
    if (launchError) {
      throw new Error(launchError);
    }

    const existingDbSession = reuseExistingRecord ? this.db.getSession(sessionId) : undefined;
    if (reuseExistingRecord && !existingDbSession) {
      throw new SessionNotFoundError(sessionId);
    }

    if (existingDbSession) {
      if (existingDbSession.cwd !== cwd) throw new Error("The saved working directory changed.");
      await prepareResumeCheckout(existingDbSession);
    }
    if (!fs.existsSync(cwd)) {
      throw new Error(`Working directory does not exist: ${cwd}`);
    }
    this.checkDirectoryAvailable(cwd);

    const billingMode = options.billingMode ?? "subscription";
    const daemonSettings = this.db.getDaemonSettings();
    const sessionEnv = this.sessionEnvironment(options);
    if (billingMode === "api" && !sessionEnv.ANTHROPIC_API_KEY?.trim()) {
      if (options.requireApiKey)
        throw new Error(
          "Claude workflow steps require API billing. Configure ANTHROPIC_API_KEY in the daemon environment."
        );
      console.warn(`[Session ${sessionId}] billingMode is "api" but ANTHROPIC_API_KEY is not set`);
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

    const live = this.sessions.get(sessionId);
    if (live) await this.stopForRestart(live);

    // Create image upload directory for this session
    ensurePrivateDirectory(this.getSessionsRootDir());
    const runtimeDir = this.getSessionRuntimeDir(sessionId);
    const imageDir = this.getImageDir(sessionId);
    ensurePrivateDirectory(runtimeDir);
    ensurePrivateDirectory(imageDir);

    let sessionProcess: TmuxSession;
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
        ...launchModelFields(options),
        dangerousMode,
        providerResume,
        codexHostAccessProfileEnabled: daemonSettings.codexHostAccessProfileEnabled,
      });

      if (providerDefinition.runtime !== "tmux") {
        throw new Error(
          `Provider ${provider} needs the ${providerDefinition.runtime} runtime. Only tmux is supported.`
        );
      }
      sessionProcess = new TmuxSession({
        sessionName: `codepiper-${sessionId}`,
        command,
        cwd: effectiveCwd,
        env: sessionEnv,
        cols: 120,
        rows: 30,
        outputLogPath: `${runtimeDir}/output.log`,
        onData: (data, cursor) => this.handlePtyData(sessionId, data, cursor),
        onExit: (exitCode, signal) => this.handlePtyExit(sessionId, exitCode, signal),
        onModeChange: (mode) => this.handleModeChange(sessionId, mode),
      });
      await sessionProcess.create();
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
      ...(prior.claudeJobs && { claudeJobs: true }),
    };
    if (options.parallel) metadata.parallel = options.parallel;
    metadata.launch = {
      ...launchModelFields(options.requested ?? options),
      args,
      billingMode,
      envSetIds: options.envSetIds ?? [],
      ...((prior.launch?.ownEnv || Object.keys(options.env ?? {}).length > 0) && { ownEnv: true }),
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
      env: options.env,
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
        sessionProcess.detach();
        console.warn(`Failed to stop unregistered session ${sessionId}. Check tmux list-sessions.`);
      }
      this.cleanupSessionSecretFiles(sessionId);
      this.cleanupImageDir(sessionId);
      throw error;
    }
    this.sessions.set(sessionId, session);
    this.setPace(session);

    this.broadcastSession(session, reuseExistingRecord ? "session_updated" : "session_created");
    return this.toHandle(session);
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
  registerSession(handle: SessionHandle, process: TmuxSession): void {
    this.sessions.set(handle.id, { ...handle, process });
  }

  /**
   * Reopen a closed session by delegating to provider-native resume behavior.
   * This requires a persisted provider session id in metadata.
   */
  async resumeSession(
    sessionId: string,
    { restart = false, ...options }: ResumeOptions = {}
  ): Promise<SessionHandle> {
    if (this.terminations.has(sessionId)) throw new Error("The terminal is still stopping.");
    const choice = launchModelFields(options);
    const existing = this.sessions.get(sessionId);
    if (existing && !restart) {
      if (Object.keys(choice).length)
        throw new SessionInUseError("The terminal is running. Restart it to change the model.");
      return this.toHandle(existing);
    }

    const dbSession = this.db.getSession(sessionId);
    if (!dbSession) {
      throw new SessionNotFoundError(sessionId);
    }

    const present = !existing && (await hasTmuxSession(`codepiper-${sessionId}`));
    if (present === null) throw new TmuxUnavailableError();
    if (present) throw new SessionInUseError(await openTerminalReason(sessionId));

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

    const saved = splitModelArgs(provider.id, launch?.args ?? []);
    const before = { ...launchModelFields(launch ?? {}), ...saved.choice };
    const { fallbackModels } = before;
    const requested = choice.model
      ? launchModelFields({ fallbackModels, ...choice })
      : { ...before, ...choice };
    const { parentId, source } = metadata.providerSession ?? {};
    const unused = this.neverPrompted(dbSession, providerSessionId);
    const passed = unused ? requested : launchModelFields({ fallbackModels, ...choice });
    // Both CLIs reopen a conversation with its own model. Claude Code alone forgets the effort.
    if (provider.id === "claude-code" && before.effort && !(passed.model || passed.effort)) {
      const effort = readClaudeState(this.db, dbSession).observed?.effort ?? before.effort;
      if (CLAUDE_EFFORTS.includes(effort)) passed.effort = effort;
    }

    return await this.createSession({
      provider: dbSession.provider,
      cwd: dbSession.cwd,
      args: saved.args,
      ...passed,
      requested,
      restart,
      billingMode: launch?.billingMode ?? "subscription",
      dangerousMode: isDangerousModeMetadata(metadata),
      env: existing?.env,
      envSetIds: launch?.envSetIds ?? [],
      providerResume:
        // Claude saves a fork, or a conversation in its background, only with the next prompt.
        // Until then the parent has everything.
        unused && parentId
          ? { providerSessionId: parentId, mode: "fork" }
          : {
              providerSessionId,
              mode: "resume",
              unused,
              backgroundJob: backgroundJob(source),
            },
      sessionIdOverride: sessionId,
      reuseExistingRecord: true,
    });
  }

  /** Claude Code saves a conversation with its first prompt. Until then there is none to reopen. */
  private neverPrompted({ id, provider, transcriptPath }: SessionHandle, conversation: string) {
    return (
      provider === "claude-code" &&
      transcriptPath !== undefined &&
      path.basename(transcriptPath) === `${conversation}.jsonl` &&
      !fs.existsSync(transcriptPath) &&
      this.db.getTranscriptOffset(id, transcriptPath).byteOffset === 0
    );
  }

  private async stopForRestart(session: ManagedSession) {
    const state = await session.process.readPaneState(session.provider);
    if (state === "question" || session.status === "NEEDS_PERMISSION")
      throw new SessionInUseError("The terminal has an open question. Answer it before a restart.");
    if (session.turn?.state === "working")
      throw new SessionInUseError("A turn is running. Wait for it or interrupt it, then restart.");
    if (session.turn?.delegated)
      throw new SessionInUseError("A subagent is running. Wait for it, or stop the session.");
    if (this.inputQueueBySession.has(session.id))
      throw new SessionInUseError("Text is on its way to this terminal. Try again.");
    // The new terminal ends a background job of Claude itself, before it reopens the conversation.
    await this.terminate(session.id, "SIGTERM");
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

  /**
   * Re-adopt an orphaned session whose tmux is still alive but not tracked in memory.
   * Used on daemon restart and via the POST /sessions/:id/recover endpoint.
   */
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
      outputLogPath: `${this.getSessionRuntimeDir(sessionId)}/output.log`,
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
        ...(current.provider === "claude-code" && readClaudeState(this.db, current)),
        status,
        updatedAt: new Date(),
        pid: sessionProcess.pid ?? current.pid,
        process: sessionProcess,
      };
      if (status === "NEEDS_PERMISSION") {
        const ask = { source: "hook", type: "PermissionRequest", order: "desc", limit: 1 } as const;
        const [asked] = this.db.getEventsBySessionId(sessionId, ask);
        session.waitingSince = asked?.timestamp ?? current.updatedAt;
      }
      this.db.updateSession(sessionId, { status });
      this.sessions.set(sessionId, session);
      this.setPace(session);
    } catch (error) {
      sessionProcess.detach();
      if (error instanceof TmuxSessionMissingError) this.markMissingSessionStopped(dbSession);
      throw error;
    }

    this.broadcastSession(session);

    // Resume transcript tailer if path is known
    if (session.transcriptPath) {
      try {
        await this.startTranscriptTailer(sessionId, session.transcriptPath);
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
    return await this.requireSession(sessionId).process.captureVisiblePane();
  }

  /** Show a terminal without delay, starting with its current screen, until the caller lets go. */
  watchTerminal(id: string): () => void {
    this.watchers.set(id, (this.watchers.get(id) ?? 0) + 1);
    const session = this.sessions.get(id);
    if (session?.process.live) session.process.refresh();
    else if (session) this.setPace(session);
    let watching = true;
    return () => {
      if (!watching) return;
      watching = false;
      const left = (this.watchers.get(id) ?? 1) - 1;
      if (left) this.watchers.set(id, left);
      else this.watchers.delete(id);
      const current = this.sessions.get(id);
      if (current) this.setPace(current);
    };
  }

  /** A terminal reads its own screen while somebody looks at it or its status depends on it. */
  private setPace({ id, status, process }: ManagedSession) {
    const live = this.watchers.has(id) || status === "STARTING" || status === "NEEDS_PERMISSION";
    process.setLive?.(live);
    if (!live) this.idleTimer ??= setInterval(() => this.checkIdleTerminals(), 1000);
  }

  /** One tmux process tells which of all other terminals ended or wrote something. */
  private async checkIdleTerminals() {
    if (this.checkingIdle) return;
    const idle = [...this.sessions.values()].filter(({ process }) => process.live === false);
    if (!idle.length) {
      clearInterval(this.idleTimer);
      this.idleTimer = undefined;
      this.idleUnreachable = false;
      return;
    }
    this.checkingIdle = true;
    const panes = await listTmuxPanes();
    this.checkingIdle = false;
    this.idleUnreachable = !panes;
    // An unreadable tmux proves nothing about its terminals.
    if (!panes) return;
    for (const { process } of idle) process.checkIdle(panes.get(process.target));
  }

  /** While tmux gives no answer, the states of the sessions are the last known ones. */
  get tmuxUnavailable() {
    return (
      this.idleUnreachable || [...this.sessions.values()].some(({ process }) => process.unreachable)
    );
  }

  async resizeSession(sessionId: string, cols: number, rows: number): Promise<void> {
    const session = this.requireSession(sessionId);
    await session.process.resize(cols, rows);
  }

  private checkDirectoryAvailable(cwd: string) {
    for (const root of this.removingWorktrees) {
      if (usesCheckout(cwd, root)) throw new Error("This working directory is being removed.");
    }
  }

  private checkoutInUse(root: string, ownerId: string) {
    const directories = new Set(Array.from(this.pendingLaunches.values(), ({ cwd }) => cwd));
    for (const id of this.pendingAdoptions.keys()) {
      if (id === ownerId) continue;
      const saved = this.db.getSession(id);
      if (saved) directories.add(saved.cwd);
    }
    for (const other of [...this.sessions.values(), ...listActiveDbSessions(this.db)]) {
      if (other.id === ownerId) continue;
      directories.add(other.cwd);
      const source = other.metadata?.worktree;
      if (isRecord(source) && typeof source.repoRoot === "string") directories.add(source.repoRoot);
    }
    for (const cwd of directories) {
      if (usesCheckout(cwd, root)) return true;
    }
    return false;
  }

  private async releaseCleanWorktree(session: ManagedSession): Promise<void> {
    const info = session.metadata?.worktree;
    if (!isRecord(info) || info.keep || session.metadata?.parallel) return;
    if (typeof info.repoRoot !== "string" || typeof info.worktreePath !== "string") return;
    if (info.worktreePath !== GitUtils.getWorktreePath(info.repoRoot, session.id)) return;
    try {
      if (await this.claudeJobsUse(session, fs.realpathSync(info.worktreePath))) return;
      const verified = await verifySessionWorktree(session);
      if (!verified || verified.branch !== info.branch || verified.branch === "HEAD") return;
      const [dirty, head] = await Promise.all([
        GitUtils.hasWorktreeFiles(info.worktreePath),
        GitUtils.getHead(info.worktreePath),
      ]);
      if (dirty || !head) return;
      // New launches register before their first await. Reserve the directory
      // between the last synchronous check and Git finishing removal.
      const root = fs.realpathSync(info.worktreePath);
      if (this.checkoutInUse(root, session.id)) return;
      this.removingWorktrees.add(root);
      try {
        await GitUtils.removeWorktree(info.repoRoot, info.worktreePath);
        const current = this.db.getSession(session.id);
        if (current) {
          session.metadata = { ...current.metadata, releasedWorktree: { ...verified, head } };
          this.db.updateSession(session.id, { metadata: session.metadata });
        }
      } finally {
        this.removingWorktrees.delete(root);
      }
    } catch {
      console.warn(`Could not finish worktree cleanup for ${session.id}. Check git worktree list.`);
    }
  }

  stopSession(sessionId: string): Promise<void> {
    return this.endSession(sessionId, "SIGTERM");
  }

  killSession(sessionId: string): Promise<void> {
    return this.endSession(sessionId, "SIGKILL");
  }

  private async endSession(sessionId: string, signal: "SIGTERM" | "SIGKILL") {
    // A restart would open the terminal again right after this.
    const launch = this.pendingLaunches.get(sessionId);
    if (launch) await launch.ended;
    const job = await this.terminate(sessionId, signal);
    if (job)
      throw new Error(
        `The terminal is closed, but Claude did not confirm that its background job ${job} has ended. Check it with: claude agents`
      );
  }

  /** Returns the background job of Claude that can still be working. */
  private async terminate(sessionId: string, signal: "SIGTERM" | "SIGKILL") {
    const pending = this.terminations.get(sessionId);
    if (pending) return pending;
    const session = this.requireSession(sessionId);
    // Claim cleanup before a synchronous process exit callback can run.
    const task = Promise.resolve().then(() => this.closeSession(session, signal));
    this.terminations.set(sessionId, task);
    try {
      return await task;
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
    const { providerSession }: SessionMetadataShape = session.metadata ?? {};
    const job = backgroundJob(providerSession?.source);
    const ended = !job || (await this.endClaudeJob(session, job));
    if (ended) await this.releaseCleanWorktree(session);
    await this.cleanupExitedSession(id);
    if (!ended) return job;
  }

  private checkDeletable(id: string) {
    const saved = this.db.getSession(id);
    if (!saved) throw new SessionNotFoundError(id);
    if (
      this.sessions.has(id) ||
      this.pendingLaunches.has(id) ||
      this.pendingAdoptions.has(id) ||
      this.terminations.has(id) ||
      ACTIVE_SESSION_STATUSES.includes(saved.status)
    )
      throw new SessionInUseError("Stop this session before deleting its history.");
    if (this.db.isSessionKept(id))
      throw new SessionInUseError("This history is kept. Stop keeping it before you delete it.");
    if (inActiveWorkflow(this.db.db, id))
      throw new SessionInUseError("An unfinished workflow uses this session. Cancel it first.");
  }

  /** Delete one closed session's saved history. Worktrees and the provider's own files stay. */
  async deleteSession(id: string): Promise<void> {
    this.checkDeletable(id);
    const present = await hasTmuxSession(`codepiper-${id}`);
    if (present === null) throw new TmuxUnavailableError();
    if (present) throw new SessionInUseError(await openTerminalReason(id));
    // A resume, a keep or a workflow could have claimed it while tmux answered.
    this.checkDeletable(id);
    this.db.deleteSession(id);
    this.forgetSessions([id]);
  }

  /**
   * Call after the records are gone. The last saved screen and leftover uploads outlive the
   * terminal, not its record, and open dashboards must drop the row.
   */
  forgetSessions(ids: string[]) {
    if (ids.length) this.db.scrubDeleted();
    for (const id of ids) {
      this.wsManager?.broadcastSessionChange({ type: "session_deleted", sessionId: id });
      if (!/^[\w-]+$/.test(id)) continue;
      try {
        fs.rmSync(this.getSessionRuntimeDir(id), { recursive: true, force: true });
      } catch (error) {
        console.warn(`Could not remove saved files of session ${id}:`, error);
      }
    }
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

        this.sessions.get(sessionId)?.process.detach();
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

  // Raw terminal keystrokes can answer a permission question. Composed prompts cannot.
  async sendText(
    sessionId: string,
    text: string,
    prompt?: {
      submit: boolean;
      signal?: AbortSignal;
      initial?: boolean;
      beforeWrite?: () => Promise<void>;
    }
  ): Promise<void> {
    const target = this.requireSession(sessionId);
    const check = (delivered: boolean) => {
      if (target.process.closed || this.sessions.get(sessionId) !== target)
        throw new Error(`Session ${sessionId} is closed`);
      prompt?.signal?.throwIfAborted();
      if (prompt && target.status === "NEEDS_PERMISSION") throw new PromptBlockedError(delivered);
    };
    const terminal = target.process;
    // Do not wait otherwise: inputs must join the queue in the order they arrived.
    if (prompt && target.status === "NEEDS_PERMISSION") await this.checkPermissionAnswered(target);
    check(false);
    if (prompt?.initial) {
      const deadline = performance.now() + INPUT_READY_MS;
      let started = target.provider !== "claude-code";
      while (true) {
        check(false);
        if (!started)
          started =
            this.db.getEventsBySessionId(sessionId, {
              source: "hook",
              type: "SessionStart",
              limit: 1,
            }).length > 0;
        if (started && (await terminal.readPaneState(target.provider)) === "input") break;
        if (performance.now() >= deadline)
          throw new Error(
            "The provider did not show a ready input prompt. No workflow text was sent. Check the terminal for setup questions."
          );
        await Bun.sleep(100);
      }
    }
    // Only Claude Code reports its questions, and only those of the conversation it shows. Enter
    // would accept whatever is open, so look at the screen itself.
    const checkScreen = async (delivered: boolean) => {
      check(delivered);
      if (!prompt) return;
      const state = await terminal.readPaneState(target.provider, !delivered);
      check(delivered);
      if (state === "question" || state === "menu") throw new PromptBlockedError(delivered);
      if (prompt.initial && !delivered && state !== "input")
        throw new Error("The input prompt changed. No workflow text was sent.");
    };
    await this.enqueueInputOperation(sessionId, async () => {
      check(false);
      await this.autoExitScrollMode(target);
      check(false);
      if (prompt?.beforeWrite) await prompt.beforeWrite();
      await checkScreen(false);
      try {
        // Codex takes an Enter soon after quickly typed text as a new line, but not after a paste.
        if (prompt && (target.provider === "codex" || /[\r\n]/.test(text))) {
          await terminal.pastePrompt(text);
        } else {
          terminal.write(text);
          await terminal.flush();
        }
        target.updatedAt = new Date();
      } catch (error) {
        throw inputError("send text", sessionId, error);
      }
      if (!prompt?.submit) return;
      // Some TUIs need a render turn to process pasted text before Enter.
      await Bun.sleep(20);
      try {
        await checkScreen(true);
      } catch (error) {
        if (!(error instanceof TmuxUnavailableError)) throw error;
        throw new PromptBlockedError(true, "tmux gave no answer before Enter");
      }
      await this.writeKeys(target, ["enter"]);
    });
  }

  /** Whether a question is on the screen now. An unreadable screen shows none. */
  async showsQuestion(sessionId: string): Promise<boolean> {
    const target = this.sessions.get(sessionId);
    if (!target || target.process.closed) return false;
    const state = target.process.readPaneState(target.provider);
    return (await state.catch(() => undefined)) === "question";
  }

  /** Claude draws its question only after the permission hook has ended. */
  permissionAsked(sessionId: string, opening: boolean) {
    const target = this.sessions.get(sessionId);
    if (!target) return;
    if (opening) target.questionSeen = false;
    void this.checkPermissionAnswered(target).catch(() => undefined);
  }

  /**
   * Claude reports an approved tool only when the tool ends, which can take minutes. The input
   * row returns as soon as the question is answered. It is also there for a moment before the
   * question opens, so a missing question proves nothing until one was seen.
   */
  private async checkPermissionAnswered(target: ManagedSession) {
    const { id, process: terminal } = target;
    if (terminal.closed) return;
    const state = await terminal.readPaneState(target.provider);
    if (this.sessions.get(id) !== target || target.status !== "NEEDS_PERMISSION") return;
    if (state === "question") target.questionSeen = true;
    if (!((state === "input" || state === "field") && target.questionSeen)) return;
    this.db.updateSession(id, { status: "RUNNING" });
    this.updateSessionStatus(id, "RUNNING");
  }

  async sendKeys(sessionId: string, keys: string[]) {
    const target = this.requireSession(sessionId);
    await this.enqueueInputOperation(sessionId, async () => {
      if (target.process.closed || this.sessions.get(sessionId) !== target)
        throw new Error(`Session ${sessionId} is closed`);
      await this.autoExitScrollMode(target);
      await this.writeKeys(target, keys);
    });
  }

  private async writeKeys(session: ManagedSession, keys: string[]) {
    const terminal = session.process;
    try {
      for (const key of keys) {
        await terminal.sendKey(this.mapToTmuxKey(key.trim().toLowerCase()));
      }
      session.updatedAt = new Date();
    } catch (error) {
      throw inputError("send keys", session.id, error);
    }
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

  // --- Terminal mode methods (delegated to TmuxSession) ---

  private async autoExitScrollMode(session: ManagedSession): Promise<void> {
    if (session.process.mode !== "interactive") {
      await session.process.exitScrollMode();
    }
  }

  getTerminalMode(sessionId: string): TerminalMode {
    return this.requireSession(sessionId).process.mode;
  }

  async getTerminalInfo(sessionId: string): Promise<TerminalInfo> {
    return this.requireSession(sessionId).process.getTerminalInfo();
  }

  async enterScrollMode(sessionId: string): Promise<TerminalScreen> {
    const tmux = this.requireSession(sessionId).process;
    await tmux.enterScrollMode();
    return tmux.readTerminal();
  }

  async exitScrollMode(sessionId: string): Promise<TerminalScreen> {
    const tmux = this.requireSession(sessionId).process;
    await tmux.exitScrollMode();
    return tmux.readTerminal();
  }

  async scrollTerminal(
    sessionId: string,
    direction: "up" | "down",
    options?: { lines?: number; page?: boolean }
  ): Promise<TerminalScreen> {
    const tmux = this.requireSession(sessionId).process;
    if (options?.page) return tmux.scrollPage(direction);
    return tmux.scroll(direction, options?.lines ?? 1);
  }

  async scrollToEdge(sessionId: string, edge: "top" | "bottom"): Promise<TerminalScreen> {
    return this.requireSession(sessionId).process.scrollToEdge(edge);
  }

  async searchTerminal(sessionId: string, query: string): Promise<TerminalScreen> {
    return this.requireSession(sessionId).process.searchBackward(query);
  }

  async searchNext(sessionId: string): Promise<TerminalScreen> {
    return this.requireSession(sessionId).process.searchNext();
  }

  async searchPrevious(sessionId: string): Promise<TerminalScreen> {
    return this.requireSession(sessionId).process.searchPrevious();
  }

  updateSessionStatus(sessionId: string, status: SessionStatus): void {
    const session = this.requireSession(sessionId);
    if (session.status === status) return;
    session.status = status;
    session.updatedAt = new Date();
    session.waitingSince = session.updatedAt;
    this.setPace(session);
    this.broadcastSession(session);
  }

  /** Learn from one event of Claude Code whether a turn runs, and with which model. */
  followClaude(sessionId: string, event: ClaudeEvent) {
    const session = this.sessions.get(sessionId);
    if (session?.provider !== "claude-code") return;
    const turn = followTurn(session.turn, event);
    const observed = event.source === "hook" ? observe(session.observed, event) : session.observed;
    if (turn === session.turn && observed === session.observed) return;
    session.turn = turn;
    session.observed = observed;
    this.broadcastSession(session);
  }

  setSessionCustomName(sessionId: string, customName: string | null): SessionHandle {
    const session = this.requireSession(sessionId);
    session.metadata = withSessionCustomName(session.metadata, customName);
    session.updatedAt = new Date();
    this.db.updateSession(sessionId, { metadata: session.metadata });
    this.broadcastSession(session);

    return this.toHandle(session);
  }

  /** Remember which conversation the terminal shows, so that Resume opens that one. */
  captureClaudeConversation(sessionId: string, data: Record<string, unknown>) {
    const session = this.sessions.get(sessionId);
    const { source, session_id: id, cwd, prompt_id: prompt } = data;
    if (session?.provider !== "claude-code" || (cwd && !sameDirectory(cwd, session.cwd))) return;
    if (typeof id !== "string" || !UUID.test(id)) return;
    const parentId = forkSource(session);
    const current = parentId ?? resumeTarget(session);
    if (id.toLowerCase() === current?.toLowerCase()) return;
    // The left arrow moves the conversation to a background job of Claude under a new ID. Before
    // the first prompt that is a plain start. Later the transcript names the new conversation.
    const starts = source === "startup" && !data.agent_type;
    const continues = source === "fork" && !prompt && this.continuesIn(sessionId, id);
    // Claude also reports "fork" for a copy that leaves this terminal where it was. Trust it
    // when CodePiper asked for the fork, or when a prompt did: /branch moves the terminal.
    const moved = parentId
      ? source === "fork" || source === "resume"
      : source === "clear" || source === "resume" || (source === "fork" && Boolean(prompt));
    if (!parentId && (starts || continues))
      this.recordBackgroundJob(session, id, continues ? current : undefined);
    else if (moved) {
      // A job keeps the name of its first conversation.
      const { providerSession }: SessionMetadataShape = session.metadata ?? {};
      const saved = providerSession?.source;
      this.recordProviderSession(session, {
        id,
        ...(parentId && { parentId }),
        mode: "resume",
        source: saved?.startsWith(BACKGROUND_JOB) ? saved : "claude-session-start",
      });
    }
  }

  /**
   * A person can open another conversation from Claude's own list. Claude does not report that,
   * but the next prompt of that conversation is then on the screen of this terminal too.
   */
  async captureShownConversation(sessionId: string, data: Record<string, unknown>) {
    const session = this.sessions.get(sessionId);
    const { session_id: id, prompt } = data;
    if (session?.provider !== "claude-code" || forkSource(session)) return false;
    if (typeof id !== "string" || !UUID.test(id) || id === resumeTarget(session)) return false;
    const [line = ""] = typeof prompt === "string" ? prompt.trim().split("\n", 1) : [];
    if (!line) return false;
    const row = `❯ ${Array.from(line).slice(0, 20).join("")}`;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) await Bun.sleep(250);
      const screen = await session.process.captureVisiblePane().catch(() => "");
      const rows = Bun.stripANSI(screen).replaceAll("\u00a0", " ").split("\n");
      if (!rows.some((shown) => shown.startsWith(row))) continue;
      if (this.sessions.get(sessionId) !== session) return false;
      this.recordBackgroundJob(session, id);
      return true;
    }
    return false;
  }

  private continuesIn(sessionId: string, id: string) {
    this.drainTranscript(sessionId);
    const moves = { source: "transcript", type: "continued-in", order: "desc", limit: 1 } as const;
    const [move] = this.db.getEventsBySessionId(sessionId, moves);
    return isRecord(move?.payload) && move.payload.continuedInSessionId === id;
  }

  private recordBackgroundJob(session: ManagedSession, id: string, parentId?: string) {
    const source = BACKGROUND_JOB + id.slice(0, 8);
    session.metadata = { ...session.metadata, claudeJobs: true };
    this.recordProviderSession(session, {
      id,
      ...(parentId && { parentId }),
      mode: "resume",
      source,
    });
  }

  async setTranscriptPath(sessionId: string, transcriptPath: string): Promise<void> {
    const session = this.requireSession(sessionId);

    await this.startTranscriptTailer(sessionId, transcriptPath);
    session.transcriptPath = transcriptPath;
    session.updatedAt = new Date();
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
    const {
      process: _,
      env: _env,
      questionSeen: _seen,
      waitingSince: _since,
      turn: _turn,
      ...handle
    } = session;
    const activity = activityOf(session);
    return { ...handle, ...(activity && { activity }) };
  }

  private broadcastSession(
    session: ManagedSession,
    type: "session_created" | "session_updated" = "session_updated"
  ) {
    this.wsManager?.broadcastSessionChange({ type, session: this.toHandle(session) });
  }

  drainTranscript(sessionId: string): void {
    this.tailers.get(sessionId)?.drain();
  }

  private async startTranscriptTailer(sessionId: string, transcriptPath: string): Promise<void> {
    const { db, eventBus } = this;
    const { byteOffset, lastLineHash } = db.getTranscriptOffset(sessionId, transcriptPath);
    const checkpoint = (offset: number, hash: string) =>
      db.updateTranscriptOffset(sessionId, transcriptPath, {
        byteOffset: offset,
        lastLineHash: hash,
      });

    const ingest = db.db.transaction((lines: readonly string[], offset: number, hash: string) => {
      const events = [];
      for (const line of lines) {
        const event = this.persistTranscriptLine(sessionId, line);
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
        for (const event of events) {
          this.followClaude(sessionId, event);
          eventBus.emit("session:event", event);
        }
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

  private persistTranscriptLine(sessionId: string, line: string) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      // A malformed but complete record must not block later records. Never log the line.
      console.warn(`Skipping malformed transcript record for session ${sessionId}`);
      return;
    }
    if (!isRecord(parsed)) return;

    const type = typeof parsed.type === "string" && parsed.type ? parsed.type : "unknown";
    const timestamp = transcriptTime(parsed.timestamp) ?? new Date();
    const record = { sessionId, source: "transcript" as const, type, timestamp, payload: parsed };
    const id = this.db.insertEvent(record);

    const usage = type === "assistant" ? transcriptUsage(parsed) : undefined;
    if (usage) this.db.insertTokenUsage({ sessionId, eventId: id, timestamp, ...usage });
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
    if (session?.status === "NEEDS_PERMISSION")
      void this.checkPermissionAnswered(session).catch(() => undefined);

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

      this.setPace(session);
      this.broadcastSession(session);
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
      if (newStatus === "CRASHED") this.notifyCrash(session, exitCode);
    } catch (error) {
      if (!this.isExpectedClosedDbError(error)) {
        console.warn(`Failed to persist exit status for session ${sessionId}:`, error);
      }
    }

    this.broadcastSession(session);

    // Natural exits can happen outside explicit stop/kill paths.
    // Ensure per-session resources are cleaned up and in-memory state is released.
    void this.cleanupExitedSession(sessionId).catch((error) => {
      console.warn(`Session exit cleanup failed for ${sessionId}:`, error);
    });
  }

  private notifyCrash(session: ManagedSession, exitCode: number) {
    const sessionLabel = getSessionDisplayName(session);
    notifySession({ db: this.db, eventBus: this.eventBus }, session, {
      eventType: "session.crashed",
      title: "Session crashed",
      body: `${sessionLabel} ended with exit code ${exitCode}.`,
      payload: { sessionId: session.id, sessionLabel, provider: session.provider, exitCode },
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
    this.broadcastSession(session);
  }
}
