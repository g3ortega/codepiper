/**
 * TmuxSession - manages a tmux session for true TTY support
 *
 * Provides real terminal for applications like Claude Code that rely on
 * physical keyboard input vs programmatic PTY input (Ink library limitation).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import {
  findTmuxPane,
  hasTmuxSession,
  listTmuxPanes,
  type PaneStatus,
  runTmuxClient,
  TmuxSessionMissingError,
  TmuxUnavailableError,
} from "./tmuxSessionProbe";

export type TerminalMode = "interactive" | "scroll" | "search";

const SAFE_FALLBACK_ENV_KEYS = [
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
];
/** A server that hangs must not hold its clients, a stop or an HTTP request forever. */
const TMUX_TIMEOUT_MS = 10_000;
/** `codepiper tail` follows the saved screen. */
const SAVE_SCREEN_MS = 1000;
const SAFE_ENV_NAME = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export interface TerminalInfo {
  mode: TerminalMode;
  cols: number;
  rows: number;
  scrollPosition?: number;
  historySize?: number;
}

export interface TerminalCursor {
  x: number;
  y: number;
  visible: boolean;
}

export interface TerminalScreen {
  info: TerminalInfo;
  output: string;
  cursor?: TerminalCursor;
}

const INFO_FORMAT =
  "#{pane_in_mode}:#{scroll_position}:#{history_size}:#{pane_width}:#{pane_height}";

export interface TmuxSessionOptions {
  sessionName: string;
  command: string[];
  cwd: string;
  env: Record<string, string>;
  cols?: number;
  rows?: number;
  historyLimit?: number;
  onData?: (data: string, cursor?: TerminalCursor) => void;
  onExit?: (exitCode: number, signal: string | null) => void;
  onModeChange?: (mode: TerminalMode) => void;
  outputLogPath?: string; // Latest visible screen, replaced atomically.
}

class TmuxCommandError extends Error {
  constructor(
    readonly command: string,
    readonly code: number,
    readonly detail: string
  ) {
    super(`tmux ${command} failed (exit ${code}): ${detail}`);
  }
}

interface PaneSnapshot {
  content: string;
  cursor: TerminalCursor | null;
  exitCode: number | null;
  /** The values of INFO_FORMAT. */
  info: string;
}

export class TmuxSession {
  private sessionName: string;
  private command: string[];
  private cwd: string;
  private env: Record<string, string>;
  private cols: number;
  private rows: number;
  private deferredResize?: { cols: number; rows: number };
  private historyLimit: number;
  private onDataCallback?: (data: string, cursor?: TerminalCursor) => void;
  private onExitCallback?: (exitCode: number, signal: string | null) => void;
  private _live = true;
  /** Whether tmux gave no answer when this terminal last read its screen. */
  unreachable = false;
  private polling = false;
  private frameWanted = false;
  private capturedAt = 0;
  private pollTimeout?: Timer;
  private monitorInterval?: Timer;
  private monitoring = false;
  private pendingExit?: Promise<void>;
  private lastContent = "";
  private consecutiveUnchanged = 0;
  private consecutiveErrors = 0;
  private outputLogPath?: string;
  private savedContent = "";
  private savedAt = Number.NEGATIVE_INFINITY;
  private saveTimer?: Timer;
  private writeBuffer = "";
  private writeTimer?: Timer;
  private pendingWrite?: Promise<void>;
  private pasteFlags?: string;
  private _closed = false;
  private _exitCallbackFired = false;
  private _pid?: number;
  /** A person can split the window in tmux itself. Only this pane belongs to the provider. */
  private _paneId?: string;
  private _mode: TerminalMode = "interactive";
  private onModeChangeCallback?: (mode: TerminalMode) => void;
  private pollCount = 0;
  private lastCaptureStatus = Number.NEGATIVE_INFINITY;
  private lastCursor: TerminalCursor | null = null;
  private cursorMarkerSeq = 0;

  constructor(options: TmuxSessionOptions) {
    this.sessionName = options.sessionName;
    this.command = options.command;
    this.cwd = options.cwd;
    this.env = options.env;
    this.cols = options.cols ?? 120;
    this.rows = options.rows ?? 30;
    this.historyLimit = options.historyLimit ?? 50000;
    this.onDataCallback = options.onData;
    this.onExitCallback = options.onExit;
    this.onModeChangeCallback = options.onModeChange;
    this.outputLogPath = options.outputLogPath;

    // Ensure output log directory exists with restrictive permissions
    if (this.outputLogPath) {
      const dir = path.dirname(this.outputLogPath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      try {
        fs.chmodSync(dir, 0o700);
      } catch {
        // best-effort on non-POSIX filesystems
      }

      // Pre-create log file with owner-only permissions.
      const fd = fs.openSync(this.outputLogPath, "a", 0o600);
      fs.closeSync(fd);
      try {
        fs.chmodSync(this.outputLogPath, 0o600);
      } catch {
        // best-effort on non-POSIX filesystems
      }
    }
  }

  get closed(): boolean {
    return this._closed;
  }

  get pid(): number | undefined {
    return this._pid;
  }

  /** A new tmux server gives the same pane IDs again, so the session is part of the name. */
  get target(): string {
    return `=${this.sessionName}:${this._paneId ? `.${this._paneId}` : ""}`;
  }

  get mode(): TerminalMode {
    return this._mode;
  }

  /** Whether this terminal reads its own screen. Otherwise its owner calls checkIdle(). */
  get live(): boolean {
    return this._live;
  }

  setLive(live: boolean): void {
    if (this._live === live) return;
    this._live = live;
    if (this._closed) return;
    this.stopOutputStreaming();
    if (!live) return;
    this.refresh();
    this.monitorSessionExit();
  }

  /** Send the current screen at once, even if it has not changed. */
  refresh(): void {
    if (this._closed || !this.onDataCallback) return;
    this.frameWanted = true;
    this.consecutiveUnchanged = 0;
    void this.pollOutput();
  }

  /** One line of a listing of all terminals replaces the own polling of an idle one. */
  checkIdle(pane?: PaneStatus): void {
    if (this._live || this._closed || this.pendingExit) return;
    if (!pane) return void this.checkSessionAlive();
    const { dead, activity, cols, rows } = pane;
    // Activity has whole seconds, so output of the second of the last capture can be newer.
    if (!dead && activity < this.capturedAt && cols === this.cols && rows === this.rows) return;
    this.cols = cols;
    this.rows = rows;
    void this.pollOutput();
  }

  /**
   * Create and start the tmux session
   */
  async create(): Promise<void> {
    // Execute command under a clean environment to avoid inheriting
    // potentially sensitive variables from the tmux server process.
    // Include safe fallbacks so direct TmuxSession usage (tests, tools)
    // still has PATH/HOME/etc. when not provided explicitly.
    const commandEnv: Record<string, string> = {};
    for (const key of SAFE_FALLBACK_ENV_KEYS) {
      const value = this.env[key] ?? process.env[key];
      if (value !== undefined) {
        commandEnv[key] = value;
      }
    }
    for (const [key, value] of Object.entries(this.env)) {
      commandEnv[key] = value;
    }

    const envArgs: string[] = [];
    for (const [key, value] of Object.entries(commandEnv)) {
      if (!SAFE_ENV_NAME.test(key)) {
        throw new Error(`Invalid environment variable name: ${key}`);
      }
      envArgs.push(`${key}=${value}`);
    }

    const placeholder = ["-c", this.cwd, "env", "-i", "PATH=/bin:/usr/bin", "sleep", "30"];
    const window = await this.reserveSession(placeholder);
    const { target } = this;
    try {
      // Before 3.7, tmux applies history-limit only to panes created after it. So replace the
      // first window. remain-on-exit captures even an immediate exit of the real command.
      const created = await this.runTmux([
        ...["set-option", "-t", target, "history-limit", String(this.historyLimit), ";"],
        ...["new-window", "-k", "-t", `${target}${window}`, ...placeholder, ";"],
        ...["set-option", "-p", "-t", target, "remain-on-exit", "on", ";"],
        ...["display-message", "-p", "-t", target, "#{pane_id} #{history_limit}"],
      ]);
      const [paneId = "", limit = ""] = created.trim().split(" ");
      if (Number(limit) < this.historyLimit)
        console.warn(`tmux keeps only ${limit} lines of history for ${this.sessionName}.`);
      // The real command must never be retried.
      await this.runTmux([
        "respawn-pane",
        "-k",
        "-t",
        target,
        "-c",
        this.cwd,
        "env",
        "-i",
        ...envArgs,
        ...this.command,
      ]);
      this._paneId = paneId || undefined;
    } catch (error) {
      await this.killTmuxSession().catch(() => 1);
      throw error;
    }

    await this.watchPane();
  }

  private async reserveSession(placeholder: string[]): Promise<string> {
    // A client can reach the previous server just as its final session exits.
    // A lost reply is ambiguous. Only repeat a disposable, time-limited placeholder.
    const args = [
      ...["new-session", "-d", "-P", "-F", "#{window_index}", "-s", this.sessionName],
      ...["-x", String(this.cols), "-y", String(this.rows), ...placeholder],
    ];
    for (let attempt = 0; ; attempt++) {
      try {
        return (await this.runTmux(args)).trim();
      } catch (error) {
        if (
          !(error instanceof TmuxCommandError) ||
          error.code !== 1 ||
          error.detail !== "server exited unexpectedly" ||
          attempt >= 2
        ) {
          throw error;
        }
        await Bun.sleep(25 * 2 ** attempt);
      }
    }
  }

  /**
   * Adopt an existing tmux session (skip creation).
   * Used to re-attach to orphaned sessions after daemon restart.
   * Starts output polling and exit monitoring without creating a new tmux session.
   */
  async adopt(): Promise<void> {
    const pane = await findTmuxPane(this.sessionName);
    if (pane === null) throw new TmuxUnavailableError();
    if (!pane) {
      throw new TmuxSessionMissingError(`Tmux session ${this.sessionName} is no longer running`);
    }
    this._paneId = pane;

    // Ensure remain-on-exit is set for adopted sessions too
    try {
      await this.runTmux(["set-option", "-p", "-t", pane, "remain-on-exit", "on"]);
    } catch {
      // best-effort
    }

    await this.watchPane();
  }

  private async watchPane() {
    try {
      const pane = await this.runTmux([
        "display-message",
        "-p",
        "-t",
        this.target,
        "#{pane_pid}:#{window_width}:#{window_height}:#{pane_in_mode}",
      ]);
      const [pid, cols, rows, inMode] = pane.trim().split(":").map(Number);
      if (pid && pid > 0) this._pid = pid;
      if (cols && cols > 0) this.cols = cols;
      if (rows && rows > 0) this.rows = rows;
      if (inMode === 1) this._mode = "scroll";
    } catch {
      // A failed probe must not tear down a running pane. Keep the launch dimensions.
    }
    if (!this._live) return;
    this.schedulePoll();
    this.monitorSessionExit();
  }

  /**
   * Detach from the tmux session without killing it.
   * Stops output polling and exit monitoring, allowing the daemon to
   * shut down while the tmux session continues running.
   */
  detach(): void {
    this.stopOutputStreaming();
    this.saveScreen();
    void this.flush();
    this._closed = true;
  }

  private schedulePoll(): void {
    clearTimeout(this.pollTimeout);
    if (this._closed || !this._live || !this.onDataCallback) return;

    let delay: number;
    if (this.consecutiveErrors > 0) {
      // Error backoff: 1s, 2s, 4s, 8s, max 30s
      delay = Math.min(1000 * 2 ** (this.consecutiveErrors - 1), 30000);
    } else if (this.consecutiveUnchanged >= 20) {
      delay = 500; // Idle (2+ seconds unchanged) — save CPU
    } else if (this.consecutiveUnchanged >= 5) {
      delay = 200; // Settling — moderate
    } else {
      delay = 100; // Active — responsive
    }

    this.pollTimeout = setTimeout(() => this.pollOutput(), delay);
  }

  private async pollOutput(): Promise<void> {
    if (this._closed || this.polling) return;
    this.polling = true;
    // Leave the polling loop intact if a stop fails while this reading is waiting.
    if (this.pendingExit) await this.pendingExit.catch(() => undefined);
    else await this.readScreen();
    this.polling = false;
    this.schedulePoll();
  }

  private async readScreen(): Promise<void> {
    let exitCode: number | null = null;

    try {
      const snapshot = await this.capturePaneSnapshot();
      const { content, cursor } = snapshot;
      exitCode = snapshot.exitCode;
      if (this._closed) return; // Session killed during capture

      this.unreachable = false;
      this.consecutiveErrors = 0; // Reset on success
      this.pollCount++;

      // Periodically sync mode state with tmux reality (every 10th poll)
      // because a person can leave copy-mode in tmux itself.
      if (
        this.pollCount % 10 === 0 &&
        this._mode !== "interactive" &&
        snapshot.info.startsWith("0:")
      ) {
        await this.returnToInput().catch(() => undefined);
      }

      // Track both content and cursor changes.
      // Some TUIs move the cursor without mutating visible text.
      const contentChanged = content !== this.lastContent;
      const cursorChanged = !this.isSameCursor(cursor, this.lastCursor);

      if (contentChanged || cursorChanged || this.frameWanted) {
        this.frameWanted = false;
        this.consecutiveUnchanged = 0;
        if (contentChanged) {
          this.lastContent = content;
        }
        this.lastCursor = cursor;

        if (!this._closed) this.onDataCallback?.(content, cursor ?? undefined);
        if (contentChanged) {
          const wait = Math.max(0, this.savedAt + SAVE_SCREEN_MS - performance.now());
          this.saveTimer ??= setTimeout(() => this.saveScreen(), wait);
        }
      } else {
        this.consecutiveUnchanged++;
      }
    } catch (err) {
      this.unreachable = err instanceof TmuxUnavailableError;
      this.capturedAt = 0;
      if (!(this._closed || this.pendingExit)) {
        if (err instanceof TmuxCommandError || this.consecutiveErrors > 0) {
          await this.checkSessionAlive();
          if (this._closed) return;
        }
        this.consecutiveErrors++;
        console.error(
          `Output polling error for ${this.sessionName} (${this.consecutiveErrors} consecutive):`,
          err
        );
      }
    }

    if (exitCode !== null) await this.finishDeadPane(exitCode);
  }

  private saveScreen(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (!this.outputLogPath || this.savedContent === this.lastContent) return;
    this.savedContent = this.lastContent;
    this.savedAt = performance.now();
    // A follower can read while a full-screen program repaints a shorter frame.
    const temp = `${this.outputLogPath}.${Bun.randomUUIDv7()}`;
    try {
      fs.writeFileSync(temp, this.lastContent, { mode: 0o600, flag: "wx" });
      fs.renameSync(temp, this.outputLogPath);
    } catch {
      // The local snapshot is optional. The tmux pane and browser stay live.
      void fs.promises.rm(temp, { force: true }).catch(() => undefined);
    }
  }

  private parseCursorParts(
    xRaw: string | undefined,
    yRaw: string | undefined,
    visibleRaw: string | undefined
  ): TerminalCursor | null {
    const x = Number.parseInt(xRaw ?? "", 10);
    const y = Number.parseInt(yRaw ?? "", 10);
    if (Number.isNaN(x) || Number.isNaN(y)) {
      return null;
    }
    return {
      x: Math.max(0, x),
      y: Math.max(0, y),
      visible: visibleRaw !== "0",
    };
  }

  private isSameCursor(a: TerminalCursor | null, b: TerminalCursor | null): boolean {
    if (a === b) return true;
    if (!(a && b)) return false;
    return a.x === b.x && a.y === b.y && a.visible === b.visible;
  }

  private stopOutputStreaming(): void {
    clearTimeout(this.pollTimeout);
    clearInterval(this.monitorInterval);
  }

  /**
   * Quick check if session is still alive. Triggers exit handling if not.
   * Called from polling error path for faster detection of externally killed sessions.
   */
  private async checkSessionAlive(): Promise<void> {
    // Without its pane the provider has ended, also when a pane beside it keeps the session.
    const present = this._paneId
      ? (await listTmuxPanes())?.has(this.target)
      : await hasTmuxSession(this.sessionName);
    if (present === false) await this.finishDeadPane(1);
  }

  private async finishDeadPane(exitCode: number): Promise<void> {
    if (this._closed || this.pendingExit) return;
    // The exit callback can immediately reuse the session name or remove its socket directory.
    this.pendingExit = this.killTmuxSession()
      .catch(() => 1)
      .then(() => this.handleSessionExit(exitCode, null));
    return this.pendingExit;
  }

  private readPaneStatus(dead?: string, status?: string): number | null {
    if (dead !== "1") return null;
    const code = Number.parseInt(status ?? "", 10);
    return Number.isNaN(code) ? 1 : code;
  }

  private monitorSessionExit(): void {
    this.monitorInterval = setInterval(async () => {
      // Streaming captures already carry pane status. Retain a watchdog for
      // sessions without a reader and for slow or failed captures.
      if (this._closed || this.pendingExit || this.monitoring) return;
      if (performance.now() - this.lastCaptureStatus < 750) return;
      this.monitoring = true;
      try {
        const info = await this.runTmux([
          "display-message",
          "-t",
          this.target,
          "-p",
          "#{pane_id}:#{pane_dead}:#{pane_dead_status}",
        ]);
        const [id, dead, status] = info.trim().split(":");
        // Without the pane, tmux answers for another one of the session.
        if (id !== this._paneId) {
          await this.checkSessionAlive();
          return;
        }
        const code = this.readPaneStatus(dead, status);
        if (code !== null) await this.finishDeadPane(code);
      } catch {
        // A missing pane can also mean the whole session has gone.
        await this.checkSessionAlive();
      } finally {
        this.monitoring = false;
      }
    }, 500);
  }

  private handleSessionExit(exitCode: number, signal: string | null): void {
    if (this._closed) return;

    this._closed = true;

    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = undefined;
    }

    this.stopOutputStreaming();
    this.saveScreen();

    this.fireExitCallback(exitCode, signal);
  }

  /**
   * Fire the exit callback exactly once (guard against double-fire in kill + monitor race)
   */
  private fireExitCallback(exitCode: number, signal: string | null): void {
    if (this._exitCallbackFired) return;
    this._exitCallbackFired = true;

    if (this.onExitCallback) {
      this.onExitCallback(exitCode, signal);
    }
  }

  /** Batch direct writes for at most 10ms even when a sender never stops typing. */
  write(data: string): void {
    if (this._closed) {
      throw new Error("Cannot write to closed tmux session");
    }
    if (this.pendingExit) throw new TmuxUnavailableError();

    this.writeBuffer += data;
    this.writeTimer ??= setTimeout(() => this.flush(), 10);
  }

  /** A following key must wait for the tmux client, even after the timer fired. */
  flush(): Promise<void> {
    clearTimeout(this.writeTimer);
    this.writeTimer = undefined;
    if (!this.writeBuffer) return this.pendingWrite ?? Promise.resolve();

    const data = this.writeBuffer;
    this.writeBuffer = "";
    const write = this.pendingWrite
      ? this.pendingWrite.then(() => this.writeLiteral(data))
      : this.writeLiteral(data);
    this.pendingWrite = write;
    const release = () => {
      if (this.pendingWrite === write) this.pendingWrite = undefined;
    };
    void write.then(release, () => {
      release();
      console.error(`tmux write failed for session ${this.sessionName}`);
    });
    return write;
  }

  /** Input leaves the modes of tmux itself, so a prompt that is about to come leaves them first. */
  async readPaneState(provider: string, beforeInput = false): Promise<PaneState> {
    if (this._closed || this.pendingExit) throw new TmuxUnavailableError();
    const { target } = this;
    let cut = 0;
    for (let attempt = 1; ; attempt++) {
      const raw = await this.runTmux([
        ...(beforeInput ? [...this.leaveMode(), ";"] : []),
        "capture-pane",
        "-p",
        "-t",
        target,
        ";",
        "display-message",
        "-p",
        "-t",
        target,
        "#{bracket_paste_flag}:#{pane_dead}:#{cursor_flag}:#{cursor_y}:#{cursor_x}",
      ]);
      // On a busy computer tmux gives up on a format, leaves its end out and reports success.
      const status = PANE_STATUS.exec(raw.trimEnd());
      if (!status) {
        if (++cut === 3) throw new TmuxUnavailableError();
        continue;
      }
      const state = paneState(provider, raw);
      // OpenCode hides its cursor for a moment while it draws. A dialog without one keeps it hidden.
      const drawing = provider === "opencode" && status[1] === "0" && OPENCODE_EDGE.test(raw);
      if (state !== "menu" || !drawing || attempt === 8) return state;
      await Bun.sleep(50);
    }
  }

  async pastePrompt(data: string) {
    await this.flush();
    if (this._closed || this.pendingExit) throw new TmuxUnavailableError();
    return this.writeLiteral(data, true);
  }

  private async writeLiteral(data: string, prompt = false): Promise<void> {
    // tmux parses a final semicolon as a command separator, even after "--".
    if (!prompt && Buffer.byteLength(data) <= 4096 && !data.endsWith(";") && !data.includes("\0")) {
      await this.sendKeys("-l", "--", data);
      return;
    }

    // stdin avoids OS and tmux argument limits. Newer tmux needs -S to keep
    // control bytes intact. Older versions paste them literally by default.
    if (!this.pasteFlags) {
      const commands = await this.runTmux(["list-commands"]);
      this.pasteFlags = /^paste-buffer .*\[[^\]]*S/m.test(commands) ? "-drS" : "-dr";
    }
    const name = `codepiper-${crypto.randomUUID()}`;
    try {
      await this.runTmux(
        [
          "load-buffer",
          "-b",
          name,
          "-",
          ";",
          ...this.leaveMode(),
          ";",
          "paste-buffer",
          prompt ? `${this.pasteFlags}p` : this.pasteFlags,
          "-b",
          name,
          "-t",
          this.target,
        ],
        Buffer.from(data)
      );
    } catch (error) {
      // If the pane vanished before paste-buffer -d, only our buffer may remain.
      const removed = this.runTmux(["delete-buffer", "-b", name]).catch(() => undefined);
      if (error instanceof TmuxCommandError) await removed;
      throw error;
    }
  }

  async sendKey(key: string): Promise<void> {
    if (this._closed) throw new Error("Cannot send key to closed tmux session");
    if (this.pendingExit) throw new TmuxUnavailableError();
    await this.flush();
    if (this._closed) throw new Error("Cannot send key to closed tmux session");
    if (this.pendingExit) throw new TmuxUnavailableError();
    await this.sendKeys("--", key);
  }

  private sendKeys(...keys: string[]) {
    return this.runTmux([...this.leaveMode(), ";", "send-keys", "-t", this.target, ...keys]);
  }

  /**
   * A person can open copy-mode, a tree of sessions or a clock in tmux itself. They take input as
   * their own commands. tmux before 3.1b can leave only copy-mode.
   */
  private leaveMode() {
    const { target } = this;
    return [
      ...["if-shell", "-F", "-t", target, "#{==:#{pane_mode},copy-mode}"],
      `send-keys -t '${target}' -X cancel`,
      `if-shell -F -t '${target}' '#{pane_in_mode}' "copy-mode -q -t '${target}'"`,
    ];
  }

  /**
   * Resize the tmux session window (and pane).
   * Must use resize-window (not resize-pane) because detached sessions
   * constrain pane size to window size, and the window won't grow with resize-pane alone.
   */
  async resize(cols: number, rows: number): Promise<void> {
    if (this._closed) {
      throw new Error("Cannot resize closed tmux session");
    }

    // resize-window clears scrollback position. Only the final size matters on exit.
    if (this._mode !== "interactive") {
      this.deferredResize = { cols, rows };
      return;
    }

    await this.runTmux([
      "resize-window",
      "-t",
      this.target,
      "-x",
      cols.toString(),
      "-y",
      rows.toString(),
    ]);
    this.cols = cols;
    this.rows = rows;
  }

  /**
   * Kill the tmux session.
   * Flushes pending writes, attempts graceful shutdown, then kills.
   */
  kill(signal: "SIGTERM" | "SIGKILL" = "SIGTERM"): Promise<void> {
    if (this.pendingExit) return this.pendingExit;
    if (this._closed) return Promise.resolve();

    this.pendingExit = this.requestStop(signal).finally(() => {
      this.pendingExit = undefined;
    });
    return this.pendingExit;
  }

  private async requestStop(signal: "SIGTERM" | "SIGKILL"): Promise<void> {
    await this.flush().catch(() => undefined);
    if (signal === "SIGTERM") {
      try {
        await this.sendKeys("--", "C-c");
        await Bun.sleep(500);
      } catch {
        // The terminal may have exited while its last input was being delivered.
      }
    }

    const code = await this.killTmuxSession().catch(() => 1);
    if (code !== 0 && (await hasTmuxSession(this.sessionName)) !== false) {
      throw new TmuxUnavailableError();
    }
    this.handleSessionExit(signal === "SIGKILL" ? 137 : 0, signal);
  }

  private async killTmuxSession(): Promise<number> {
    const proc = Bun.spawn(["tmux", "kill-session", "-t", `=${this.sessionName}`], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      timeout: 5000,
      killSignal: "SIGKILL",
    });
    const code = await proc.exited;
    return proc.signalCode ? 1 : code;
  }

  /**
   * Public method to capture visible pane content with ANSI colors.
   * Used by the REST API for initial terminal state fetch.
   */
  async captureVisiblePane(): Promise<string> {
    return this.capturePaneVisible();
  }

  /**
   * Capture visible pane content with ANSI escape sequences for web streaming.
   * Strips trailing blank lines to avoid massive empty space in web view.
   *
   * In copy-mode (scroll/search), tmux capture-pane without -S/-E returns
   * the LIVE viewport, ignoring scroll position. We must explicitly calculate
   * the capture range from the scroll position to get the scrolled content.
   */
  private async capturePaneVisible(): Promise<string> {
    if (this._closed) {
      throw new Error("Cannot capture from closed tmux session");
    }

    const raw = await this.runTmux(await this.buildCapturePaneArgs());
    return this.normalizeCapturedContent(raw);
  }

  /**
   * Capture pane content and cursor position in a single tmux invocation.
   * This avoids race conditions where separate capture + cursor reads can
   * observe different UI frames during rapid TUI redraws (for example Codex).
   */
  private async capturePaneSnapshot(command?: string[]): Promise<PaneSnapshot> {
    if (this._closed) {
      throw new Error("Cannot capture from closed tmux session");
    }

    this.capturedAt = Math.floor(Date.now() / 1000);
    const marker = `__CODEPIPER_CURSOR_MARKER__${this.sessionName}__${this.cursorMarkerSeq++}`;
    const raw = await this.runTmux([
      ...(await this.buildCapturePaneArgs(command)),
      ";",
      "display-message",
      "-t",
      this.target,
      "-p",
      `${marker}:#{cursor_x}:#{cursor_y}:#{cursor_flag}:#{pane_dead}:#{pane_dead_status}:${INFO_FORMAT}`,
    ]);

    let cursor: TerminalCursor | null = null;
    let exitCode: number | null = null;
    let info = "";
    const lines = raw.split("\n");
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = (lines[i] ?? "").replace(/\r$/, "");
      if (!line.startsWith(`${marker}:`)) {
        continue;
      }
      const fields = line.slice(marker.length + 1).split(":");
      const [xRaw, yRaw, visibleRaw, dead, status] = fields;
      const parsedCursor = this.parseCursorParts(xRaw, yRaw, visibleRaw);
      if (!parsedCursor) {
        continue;
      }
      cursor = parsedCursor;
      if (dead === "0" || dead === "1") this.lastCaptureStatus = performance.now();
      exitCode = this.readPaneStatus(dead, status);
      info = fields.slice(5).join(":");
      lines.splice(i, 1); // Remove only validated marker metadata line
      break;
    }

    return {
      content: this.normalizeCapturedContent(lines.join("\n")),
      cursor,
      exitCode,
      info,
    };
  }

  private normalizeCapturedContent(raw: string): string {
    // Strip trailing blank lines. tmux capture-pane outputs all rows
    // including empty ones, which creates a large gap in the web view.
    const lines = raw.split("\n");
    while (lines.length > 0) {
      const lastLine = lines[lines.length - 1];
      if (lastLine === undefined || lastLine.trim() !== "") {
        break;
      }
      lines.pop();
    }
    return `${lines.join("\n")}\n`;
  }

  private async buildCapturePaneArgs(command?: string[]): Promise<string[]> {
    const args = [
      "capture-pane",
      "-t",
      this.target,
      "-p", // Print to stdout
      "-e", // Include escape sequences (colors)
      // Join wrapped lines so historical output isn't "stuck" to an older
      // pane width (for example, after switching between mobile and desktop).
      "-J",
    ];

    // In scroll/search mode, capture the scrolled region instead of live viewport
    if (command || this._mode !== "interactive") {
      try {
        const info = await this.runTmux([
          ...(command ? [...command, ";"] : []),
          "display-message",
          "-t",
          this.target,
          "-p",
          "#{scroll_position}:#{pane_height}",
        ]);
        const parts = info.trim().split(":");
        const scrollPos = Number(parts[0] ?? "0");
        const paneHeight = Number(parts[1] ?? "0");
        if (scrollPos > 0 && paneHeight > 0) {
          const startLine = -scrollPos;
          const endLine = startLine + paneHeight - 1;
          args.push("-S", String(startLine), "-E", String(endLine));
        }
      } catch (error) {
        if (command) throw error;
        // Fall through to default capture if mode query fails
      }
    }

    return args;
  }

  /** Run a copy-mode command, if there is one, and read the screen that it leads to. */
  async readTerminal(command?: string[]): Promise<TerminalScreen> {
    const { content, cursor, info } = await this.capturePaneSnapshot(command);
    return {
      info: await this.applyInfo(info),
      output: content,
      ...(cursor && { cursor }),
    };
  }

  private copyMode(...command: string[]): Promise<TerminalScreen> {
    return this.readTerminal(["send-keys", "-t", this.target, "-X", ...command]);
  }

  /**
   * Get current pane content (for debugging/testing)
   * Includes scrollback history for complete output
   */
  async capturePane(): Promise<string> {
    if (this._closed) {
      throw new Error("Cannot capture from closed tmux session");
    }

    return await this.runTmux([
      "capture-pane",
      "-t",
      this.target,
      "-p", // Print to stdout
      "-S",
      "-", // Start from beginning of scrollback
      "-e", // Include escape sequences (preserves colors)
      "-J", // Join wrapped lines for width-independent replay/debug output
    ]);
  }

  // --- Terminal mode methods (scroll / search via tmux copy-mode) ---

  /**
   * Enter scroll mode (tmux copy-mode).
   * In copy-mode, capture-pane automatically reflects the scrolled position.
   */
  async enterScrollMode(): Promise<void> {
    if (this._closed) throw new Error("Cannot enter scroll mode on closed session");
    if (this._mode !== "interactive") return; // Already in a non-interactive mode

    // Set mode BEFORE entering copy-mode to block concurrent resize calls.
    // resize-window resets scroll position, so we must block it before copy-mode.
    this._mode = "scroll";
    try {
      await this.runTmux(["copy-mode", "-t", this.target]);
    } catch (e) {
      await this.returnToInput();
      throw e;
    }
    this.onModeChangeCallback?.("scroll");
  }

  /**
   * Exit scroll/search mode and return to interactive.
   */
  async exitScrollMode(): Promise<void> {
    if (this._closed) throw new Error("Cannot exit scroll mode on closed session");
    if (this._mode === "interactive") return;

    await this.runTmux(this.leaveMode());
    await this.returnToInput();
  }

  private async returnToInput() {
    this._mode = "interactive";
    const pending = this.deferredResize;
    this.deferredResize = undefined;
    this.onModeChangeCallback?.("interactive");
    if (pending) await this.resize(pending.cols, pending.rows);
    return pending;
  }

  /**
   * Scroll up or down by a number of lines.
   * Auto-enters scroll mode if currently interactive.
   */
  async scroll(direction: "up" | "down", lines = 1): Promise<TerminalScreen> {
    return this.scrollBy("-N", String(lines), direction === "up" ? "scroll-up" : "scroll-down");
  }

  /**
   * Scroll up or down by one page.
   * Auto-enters scroll mode if currently interactive.
   */
  async scrollPage(direction: "up" | "down"): Promise<TerminalScreen> {
    return this.scrollBy(direction === "up" ? "page-up" : "page-down");
  }

  private async scrollBy(...command: string[]): Promise<TerminalScreen> {
    if (this._closed) throw new Error("Cannot scroll closed session");
    await this.enterScrollMode();
    const screen = await this.copyMode(...command);
    // The bottom is the live screen, which copy-mode would hold still.
    return screen.info.scrollPosition ? screen : this.scrollToEdge("bottom");
  }

  /**
   * Scroll to top or bottom of history.
   * Scrolling to bottom also exits scroll mode.
   */
  async scrollToEdge(edge: "top" | "bottom"): Promise<TerminalScreen> {
    if (this._closed) throw new Error("Cannot scroll closed session");

    if (edge === "top") {
      await this.enterScrollMode();
      return this.copyMode("history-top");
    }
    await this.exitScrollMode();
    return this.readTerminal();
  }

  /**
   * Search backward through terminal history.
   * Auto-enters copy-mode and sets mode to "search".
   */
  async searchBackward(query: string): Promise<TerminalScreen> {
    if (this._closed) throw new Error("Cannot search closed session");
    if (!query) throw new Error("Search query cannot be empty");

    await this.enterScrollMode();

    // Escape regex metacharacters for tmux search-backward (regex by default)
    const escaped = query.replace(/[-[\]{}()*+?.,\\^$|#]/g, "\\$&");
    const screen = await this.copyMode("search-backward", escaped);
    this._mode = "search";
    this.onModeChangeCallback?.("search");
    return { ...screen, info: { ...screen.info, mode: "search" } };
  }

  /**
   * Jump to next search match (forward in time / down).
   */
  async searchNext(): Promise<TerminalScreen> {
    if (this._closed) throw new Error("Cannot search closed session");
    if (this._mode !== "search") throw new Error("Not in search mode");

    return this.copyMode("search-again");
  }

  /**
   * Jump to previous search match (backward in time / up).
   */
  async searchPrevious(): Promise<TerminalScreen> {
    if (this._closed) throw new Error("Cannot search closed session");
    if (this._mode !== "search") throw new Error("Not in search mode");

    return this.copyMode("search-reverse");
  }

  /**
   * Get terminal info including mode, dimensions, and scroll position.
   * Syncs internal mode state with tmux reality.
   */
  async getTerminalInfo(): Promise<TerminalInfo> {
    if (this._closed) throw new Error("Cannot get info from closed session");

    return this.applyInfo(
      await this.runTmux(["display-message", "-t", this.target, "-p", INFO_FORMAT])
    );
  }

  private async applyInfo(raw: string): Promise<TerminalInfo> {
    const [inMode, scrollPos, histSize, width, height] = raw.trim().split(":");
    const cols = Number.parseInt(width ?? "", 10);
    const rows = Number.parseInt(height ?? "", 10);
    const scrollPosition = Number.parseInt(scrollPos ?? "", 10);
    const historySize = Number.parseInt(histSize ?? "", 10);

    let applied: { cols: number; rows: number } | undefined;
    if (inMode === "0" && this._mode !== "interactive") {
      applied = await this.returnToInput();
    } else if (inMode === "1" && this._mode === "interactive") {
      this._mode = "scroll";
      this.onModeChangeCallback?.("scroll");
    }

    return {
      mode: this._mode,
      cols: applied?.cols ?? (cols || this.cols),
      rows: applied?.rows ?? (rows || this.rows),
      scrollPosition: scrollPosition || 0,
      historySize: historySize || 0,
    };
  }

  /**
   * Run a tmux command, check exit code, return stdout.
   * Centralizes error handling for all tmux subprocess calls.
   */
  private async runTmux(args: string[], input?: Buffer): Promise<string> {
    const result = await runTmuxClient(args, TMUX_TIMEOUT_MS, input);
    if (!result) throw new TmuxUnavailableError();
    if (result.code !== 0) {
      throw new TmuxCommandError(args[0] ?? "", result.code, result.stderr.trim());
    }
    return result.stdout;
  }
}

const MENU_ROW = /^\s*[❯›]\s*\d+[.)]\s/;
/** Of a tall question, a pane can show only the keys below it or, for Claude, the edge above it. */
const MENU_HINT = /^\s*[❯›┃]|^▔{3}|\b(?:enter|esc)\b/i;
const OPENCODE_EDGE = /^\s*╹▀{5,}/m;
const OPENCODE_QUESTION = /△|^\s*┃\s+(?:\d+[.)]\s|Questions$|.*\b(?:enter|esc)\b)/i;
/** Of tmux: bracketed paste, dead, cursor visible, cursor row and column. */
const PANE_STATUS = /(?:^|\n)[01]?:[01]:([01]):\d+:\d+$/;

export type PaneState = "input" | "field" | "question" | "menu" | undefined;

const isRule = (line = "") => /^─{3}/.test(line);
/** Claude writes the name of the conversation into the rule above its field. */
const isTop = (line = "") => isRule(line) || /^─{0,2} .+ ─$/.test(line);
/** It also counts there the rows of a long message that scrolled away, with the "❯". */
const SCROLLED = /^─{3} ↑ \d+ more /;

/** The rows from the start of the message field to its end. Recorded from the current CLIs. */
function messageField(provider: string, lines: string[], cursorRow: number, cursorColumn: number) {
  // Codex shows the cursor only in a text field.
  if (provider === "codex") {
    const start = lines
      .map((line, row) => row <= cursorRow && /^[›!]/.test(line))
      .lastIndexOf(true);
    if (start < 0) return;
    // Older versions draw no rules. A note for a question is in rules too, but below its choices.
    const end = isRule(lines[start - 1])
      ? lines.findIndex((l, row) => row > start && isRule(l))
      : 0;
    return { start, end: end > cursorRow ? end : start };
  }
  if (provider === "opencode") {
    const edge = lines.map((line) => OPENCODE_EDGE.test(line)).lastIndexOf(true);
    const width = lines[edge]?.match(OPENCODE_EDGE)?.[0].length ?? 0;
    // A dialog and the shell beside the conversation have the cursor, but leave the field in view.
    const rows = cursorRow < 0 ? [] : lines.slice(cursorRow, edge < 0 ? undefined : edge);
    if (!(rows.length && rows.every((line) => /^\s*┃/.test(line)))) return;
    if (edge >= 0) return cursorColumn < width ? { start: edge, end: edge } : undefined;
    // In a short pane the field goes on below the last row. So can a question with a text field.
    if (lines.some((line) => OPENCODE_QUESTION.test(line))) return;
    return { start: cursorRow, end: lines.length - 1 };
  }
  // The person's own status line comes below and can have rules too.
  const start = lines
    .map((line, row) => {
      const top = lines[row - 1];
      return isTop(top) && (/^[❯!]/.test(line) || SCROLLED.test(top ?? ""));
    })
    .lastIndexOf(true);
  if (start < 0) return;
  const end = lines.findIndex((line, row) => row > start && isRule(line));
  if (end >= 0) return { start, end };
  // A short pane cuts the lower rule off, and then a list of choices would look the same.
  return MENU_ROW.test(lines[start] ?? "") ? undefined : { start, end: lines.length - 1 };
}

/**
 * What Enter would do in the pane: "input" is the empty message field and "field" one with text.
 * "question" is a numbered choice and "menu" any other screen without the field. Undefined says
 * that the pane cannot be read, or does not show one of these CLIs.
 */
export function paneState(provider: string, raw: string): PaneState {
  const lines = raw.trimEnd().split("\n");
  const [paste, dead, visible, y, x] = (lines.pop() ?? "").split(":");
  if (dead !== "0" || !y || !x) return;
  const field = messageField(provider, lines, visible === "1" ? Number(y) : -1, Number(x));
  // An earlier prompt above the field, or the text in it, can start with a number too.
  if (lines.slice(field ? field.end + 1 : 0).some((line) => MENU_ROW.test(line))) return "question";
  if (!field) return lines.some((line) => MENU_HINT.test(line)) ? "menu" : undefined;
  // tmux before 3.7 has no bracket_paste_flag and prints nothing for it.
  if (paste === "0") return;
  // Both CLIs can display a suggested prompt after the insertion point.
  const empty = Number(y) === field.start && Number(x) >= 1 && Number(x) <= 4;
  return empty && /^[❯›!]/.test(lines[field.start] ?? "") ? "input" : "field";
}
