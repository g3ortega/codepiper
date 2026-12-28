import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  Provider,
  ProviderEvent,
  ProviderId,
  SessionHandle,
  StartSessionOptions,
} from "../../../core";
import {
  launchModelArgs,
  launchModelError,
  launchModelFields,
} from "../../../core/src/launchModel";
import { PTYProcess } from "../../../daemon/src/sessions/ptyProcess";
import { generateOverlaySettings } from "./overlaySettings";

interface ActiveSession {
  handle: SessionHandle;
  pty: PTYProcess;
  outputDir: string;
  stopping?: boolean;
}

const KEY_SEQUENCES: Record<string, string> = {
  // Basic keys
  enter: "\r",
  return: "\r",
  tab: "\t",
  "shift+tab": "\x1b[Z",
  escape: "\x1b",
  esc: "\x1b",
  space: " ",
  backspace: "\x7f",
  delete: "\x1b[3~",

  // Arrow keys
  up: "\x1b[A",
  down: "\x1b[B",
  right: "\x1b[C",
  left: "\x1b[D",

  // Function keys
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

  // Special
  home: "\x1b[H",
  end: "\x1b[F",
  pageup: "\x1b[5~",
  pagedown: "\x1b[6~",
  insert: "\x1b[2~",
};

// ASCII control codes 1 through 26 correspond to Ctrl+A through Ctrl+Z.
for (const [index, key] of [..."abcdefghijklmnopqrstuvwxyz"].entries()) {
  KEY_SEQUENCES[`ctrl+${key}`] = String.fromCharCode(index + 1);
}

export class ClaudeCodeProvider implements Provider {
  public readonly id: ProviderId = "claude-code";

  private readonly sessions = new Map<string, ActiveSession>();
  private readonly starting = new Set<string>();
  private readonly eventCallbacks: Array<(evt: ProviderEvent) => void> = [];
  private readonly socketPath: string;
  private readonly enableStatusline: boolean;

  constructor(options?: {
    socketPath?: string;
    enableStatusline?: boolean;
  }) {
    this.socketPath = options?.socketPath || "/tmp/codepiper.sock";
    this.enableStatusline = options?.enableStatusline ?? false;
  }

  async startSession(opts: StartSessionOptions): Promise<SessionHandle> {
    const issue = launchModelError(this.id, opts, opts.args);
    if (issue) throw new Error(issue);
    if (this.sessions.has(opts.id) || this.starting.has(opts.id))
      throw new Error(`Session already started: ${opts.id}`);
    this.starting.add(opts.id);
    try {
      const outputDir = await mkdtemp(join(tmpdir(), "codepiper-provider-"));
      try {
        return await this.spawnSession(opts, outputDir);
      } catch (error) {
        await rm(outputDir, { recursive: true, force: true });
        throw error;
      }
    } finally {
      this.starting.delete(opts.id);
    }
  }

  private async spawnSession(opts: StartSessionOptions, outputDir: string) {
    const { id: sessionId, cwd, env, args = [], billingMode } = opts;
    // A key in subscription mode can select API billing.
    const cleanEnv = { ...env };
    if ((billingMode ?? "subscription") === "subscription") {
      delete cleanEnv.ANTHROPIC_API_KEY;
    }

    const settingsPath = await generateOverlaySettings({
      sessionId,
      outputDir,
      socketPath: this.socketPath,
      secret: randomBytes(32).toString("hex"),
      enableStatusline: this.enableStatusline,
    });

    const command = [
      "claude",
      "--session-id",
      sessionId,
      "--settings",
      settingsPath,
      ...launchModelArgs("claude-code", opts),
      ...args,
    ];
    const handle: SessionHandle = {
      id: sessionId,
      provider: this.id,
      cwd,
      status: "STARTING",
      createdAt: new Date(),
      updatedAt: new Date(),
      metadata: {
        settingsPath,
        ...((opts.model || opts.effort) && { launch: launchModelFields(opts) }),
      },
    };

    const pty = new PTYProcess({
      command,
      cwd,
      env: cleanEnv,
      cols: 120,
      rows: 30,
      onData: (data) => {
        this.emitEvent({
          sessionId,
          type: "pty_output",
          timestamp: new Date(),
          payload: { data },
        });
      },
      onExit: (exitCode, signal) => {
        const session = this.sessions.get(sessionId);
        if (session?.handle === handle)
          this.finish(session, session.stopping || exitCode === 0 ? "STOPPED" : "CRASHED");
        this.emitEvent({
          sessionId,
          type: "pty_exit",
          timestamp: new Date(),
          payload: { exitCode, signal },
        });
      },
    });

    handle.pid = pty.pid;
    this.sessions.set(sessionId, { handle, pty, outputDir });
    return handle;
  }

  async sendText(sessionId: string, text: string): Promise<void> {
    const session = this.active(sessionId);

    session.pty.write(text);
    session.handle.updatedAt = new Date();
  }

  async sendKeys(sessionId: string, keys: string[]): Promise<void> {
    const session = this.active(sessionId);

    for (const key of keys) {
      const name = key.toLowerCase();
      session.pty.write(Object.hasOwn(KEY_SEQUENCES, name) ? (KEY_SEQUENCES[name] ?? key) : key);
    }

    session.handle.updatedAt = new Date();
  }

  async stopSession(sessionId: string): Promise<void> {
    const session = this.active(sessionId);

    session.stopping = true;
    await session.pty.kill();
    if (this.sessions.get(sessionId) === session) this.finish(session, "STOPPED");
  }

  private active(id: string) {
    const session = this.sessions.get(id);
    if (!session) throw new Error(`Session not found: ${id}`);
    return session;
  }

  private finish(session: ActiveSession, status: "STOPPED" | "CRASHED") {
    session.handle.status = status;
    session.handle.updatedAt = new Date();
    this.sessions.delete(session.handle.id);
    try {
      rmSync(session.outputDir, { recursive: true, force: true });
    } catch {
      console.warn(`Could not remove temporary settings for session ${session.handle.id}.`);
    }
  }

  onEvent(cb: (evt: ProviderEvent) => void): void {
    this.eventCallbacks.push(cb);
  }

  getSessions(): string[] {
    return Array.from(this.sessions.keys());
  }

  private emitEvent(evt: ProviderEvent): void {
    for (const cb of this.eventCallbacks) {
      try {
        cb(evt);
      } catch (error) {
        console.error("Error in event callback:", error);
      }
    }
  }
}
