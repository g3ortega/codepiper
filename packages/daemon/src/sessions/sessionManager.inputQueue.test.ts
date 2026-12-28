import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { EventBus } from "@codepiper/core";
import { Database } from "../db/db";
import type { PTYProcess } from "./ptyProcess";
import { SessionManager } from "./sessionManager";
import { TmuxSession } from "./tmuxSession";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("SessionManager input queue", () => {
  let db: Database;
  let eventBus: EventBus;
  let sessionManager: SessionManager;

  beforeEach(async () => {
    db = new Database(":memory:");
    await db.init();
    eventBus = new EventBus();
    sessionManager = new SessionManager(db, eventBus);
  });

  afterEach(() => db.close());

  it("respects a workflow policy or cancellation that arrives just before input", async () => {
    const write = mock(() => {});
    const sendKey = mock(async () => {});
    const id = "preflight";
    sessionManager.registerSession(
      {
        id,
        provider: "codex",
        cwd: "/tmp",
        status: "RUNNING",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      { closed: false, write, sendKey } as unknown as PTYProcess
    );
    const controller = new AbortController();
    const prompt = (beforeWrite: () => Promise<void>) =>
      sessionManager.sendText(id, "update", {
        initial: true,
        submit: true,
        signal: controller.signal,
        beforeWrite,
      });
    await expect(
      prompt(async () => {
        throw new Error("Policy denied");
      })
    ).rejects.toThrow("Policy denied");
    await expect(prompt(async () => controller.abort())).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
    expect(sendKey).not.toHaveBeenCalled();
  });

  it("keeps paste and submit together and rejects prompts during permission requests", async () => {
    const id = "compose";
    const writes: string[] = [];
    const process = {
      closed: false,
      write(text: string) {
        writes.push(text);
      },
      async sendKey(key: string) {
        writes.push(key);
      },
    } as unknown as PTYProcess;
    sessionManager.registerSession(
      {
        id,
        provider: "claude-code",
        cwd: "/tmp",
        status: "RUNNING",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      process
    );
    const prompt = (text: string) => sessionManager.sendText(id, text, { submit: true });
    await Promise.all([prompt("review"), sessionManager.sendKeys(id, ["escape"]), prompt("next")]);
    expect(writes).toEqual(["review", "Enter", "Escape", "next", "Enter"]);
    sessionManager.updateSessionStatus(id, "NEEDS_PERMISSION");
    await expect(prompt("stop here")).rejects.toMatchObject({ textDelivered: false });
    expect(writes).toHaveLength(5);
    await sessionManager.sendKeys(id, ["escape"]);
    expect(writes.at(-1)).toBe("Escape");
  });

  it("accepts a prompt once the input row replaces an answered permission question", async () => {
    const id = "approved";
    db.createSession({ id, provider: "claude-code", cwd: "/tmp", status: "NEEDS_PERMISSION" });
    const saved = db.getSession(id);
    if (!saved) throw new Error("Missing test session");
    const writes: string[] = [];
    let pane: string | undefined = "input";
    const terminal = Object.create(TmuxSession.prototype, {
      closed: { value: false },
      readPaneState: { value: async () => pane },
      mode: { value: "interactive" },
      write: { value: (text: string) => writes.push(text) },
      flush: { value: async () => {} },
      sendKey: { value: async (key: string) => writes.push(key) },
    });
    sessionManager.registerSession(saved, terminal);
    const prompt = () => sessionManager.sendText(id, "next", { submit: true });
    // Claude draws its question a moment after it asks. Until then the input row proves nothing.
    await expect(prompt()).rejects.toMatchObject({ textDelivered: false });
    pane = "question";
    await expect(prompt()).rejects.toMatchObject({ textDelivered: false });
    pane = "input";
    await prompt();
    expect(writes).toEqual(["next", "Enter"]);
    expect(db.getSession(id)?.status).toBe("RUNNING");
  });

  it("does not press Enter after an intervening request or a workflow cancellation", async () => {
    const id = "interrupted";
    const writes: string[] = [];
    const controller = new AbortController();
    const process = {
      closed: false,
      write(text: string) {
        writes.push(text);
        if (text === "first") sessionManager.updateSessionStatus(id, "NEEDS_PERMISSION");
        else controller.abort();
      },
    } as unknown as PTYProcess;
    sessionManager.registerSession(
      {
        id,
        provider: "claude-code",
        cwd: "/tmp",
        status: "RUNNING",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      process
    );
    await expect(sessionManager.sendText(id, "first", { submit: true })).rejects.toMatchObject({
      textDelivered: true,
    });
    sessionManager.updateSessionStatus(id, "RUNNING");
    await expect(
      sessionManager.sendText(id, "second", { submit: true, signal: controller.signal })
    ).rejects.toThrow();
    expect(writes).toEqual(["first", "second"]);
  });

  it("serializes concurrent sendKeys calls per session", async () => {
    const sessionId = "queue-keys";
    const sentKeys: string[] = [];

    const mockPty = {
      pid: 32100,
      closed: false,
      write: mock(() => {}),
      sendKey: mock(async (key: string) => {
        sentKeys.push(key);
        await sleep(key === "1" ? 20 : 1);
      }),
      resize: mock(() => {}),
      kill: mock(() => Promise.resolve()),
      waitExit: mock(() => Promise.resolve({ exitCode: 0, signal: null })),
    } as unknown as PTYProcess;

    sessionManager.registerSession(
      {
        id: sessionId,
        provider: "claude-code",
        cwd: "/tmp",
        status: "RUNNING",
        createdAt: new Date(),
        updatedAt: new Date(),
        pid: 32100,
      },
      mockPty
    );

    const first = sessionManager.sendKeys(sessionId, ["1", "enter"]);
    const second = sessionManager.sendKeys(sessionId, ["2", "enter"]);

    await Promise.all([first, second]);

    expect(sentKeys).toEqual(["1", "Enter", "2", "Enter"]);
  });

  it("serializes mixed sendKeys and sendText operations", async () => {
    const sessionId = "queue-mixed";
    const operations: string[] = [];

    const mockPty = {
      pid: 32101,
      closed: false,
      write: mock((text: string) => {
        operations.push(`text:${text}`);
      }),
      sendKey: mock(async (key: string) => {
        operations.push(`key:${key}`);
        await sleep(20);
      }),
      resize: mock(() => {}),
      kill: mock(() => Promise.resolve()),
      waitExit: mock(() => Promise.resolve({ exitCode: 0, signal: null })),
    } as unknown as PTYProcess;

    sessionManager.registerSession(
      {
        id: sessionId,
        provider: "claude-code",
        cwd: "/tmp",
        status: "RUNNING",
        createdAt: new Date(),
        updatedAt: new Date(),
        pid: 32101,
      },
      mockPty
    );

    const first = sessionManager.sendKeys(sessionId, ["enter"]);
    const second = sessionManager.sendText(sessionId, "hello");

    await Promise.all([first, second]);

    expect(operations).toEqual(["key:Enter", "text:hello"]);
  });

  it("maps extended key names and modifier chords for tmux sessions", async () => {
    const sessionId = "queue-keymap-tmux";
    const sentKeys: string[] = [];

    const mockTmux = {
      pid: 32102,
      closed: false,
      write: mock(() => {}),
      sendKey: mock(async (key: string) => {
        sentKeys.push(key);
      }),
      resize: mock(() => {}),
      kill: mock(() => Promise.resolve()),
      waitExit: mock(() => Promise.resolve({ exitCode: 0, signal: null })),
    } as unknown as PTYProcess;

    sessionManager.registerSession(
      {
        id: sessionId,
        provider: "claude-code",
        cwd: "/tmp",
        status: "RUNNING",
        createdAt: new Date(),
        updatedAt: new Date(),
        pid: 32102,
      },
      mockTmux
    );

    await sessionManager.sendKeys(sessionId, [
      "backspace",
      "home",
      "end",
      "pageup",
      "pagedown",
      "insert",
      "f5",
      "ctrl+l",
      "ctrl+[",
      "alt+x",
    ]);

    expect(sentKeys).toEqual([
      "BSpace",
      "Home",
      "End",
      "PageUp",
      "PageDown",
      "IC",
      "F5",
      "C-l",
      "C-[",
      "M-x",
    ]);
  });

  it("maps modifier chords to PTY control sequences without tmux sendKey", async () => {
    const sessionId = "queue-keymap-pty";
    const writes: string[] = [];

    const mockPtyNoSendKey = {
      pid: 32103,
      closed: false,
      write: mock((chunk: string) => {
        writes.push(chunk);
      }),
      resize: mock(() => {}),
      kill: mock(() => Promise.resolve()),
      waitExit: mock(() => Promise.resolve({ exitCode: 0, signal: null })),
    } as unknown as PTYProcess;

    sessionManager.registerSession(
      {
        id: sessionId,
        provider: "claude-code",
        cwd: "/tmp",
        status: "RUNNING",
        createdAt: new Date(),
        updatedAt: new Date(),
        pid: 32103,
      },
      mockPtyNoSendKey
    );

    await sessionManager.sendKeys(sessionId, [
      "backspace",
      "home",
      "end",
      "pageup",
      "pagedown",
      "insert",
      "ctrl+l",
      "ctrl+[",
      "alt+x",
    ]);

    expect(writes).toEqual([
      "\x7f",
      "\x1b[H",
      "\x1b[F",
      "\x1b[5~",
      "\x1b[6~",
      "\x1b[2~",
      "\x0c",
      "\x1b",
      "\x1bx",
    ]);
  });

  it("keeps modifier chord corpus stable across tmux and pty mapping paths", async () => {
    const sessionTmux = "queue-corpus-tmux";
    const sessionPty = "queue-corpus-pty";
    const sentTmuxKeys: string[] = [];
    const sentPtyChunks: string[] = [];

    const mockTmux = {
      pid: 32104,
      closed: false,
      write: mock(() => {}),
      sendKey: mock(async (key: string) => {
        sentTmuxKeys.push(key);
      }),
      resize: mock(() => {}),
      kill: mock(() => Promise.resolve()),
      waitExit: mock(() => Promise.resolve({ exitCode: 0, signal: null })),
    } as unknown as PTYProcess;

    const mockPtyNoSendKey = {
      pid: 32105,
      closed: false,
      write: mock((chunk: string) => {
        sentPtyChunks.push(chunk);
      }),
      resize: mock(() => {}),
      kill: mock(() => Promise.resolve()),
      waitExit: mock(() => Promise.resolve({ exitCode: 0, signal: null })),
    } as unknown as PTYProcess;

    sessionManager.registerSession(
      {
        id: sessionTmux,
        provider: "claude-code",
        cwd: "/tmp",
        status: "RUNNING",
        createdAt: new Date(),
        updatedAt: new Date(),
        pid: 32104,
      },
      mockTmux
    );

    sessionManager.registerSession(
      {
        id: sessionPty,
        provider: "claude-code",
        cwd: "/tmp",
        status: "RUNNING",
        createdAt: new Date(),
        updatedAt: new Date(),
        pid: 32105,
      },
      mockPtyNoSendKey
    );

    const keyCorpus = [
      "ctrl+a",
      "ctrl+z",
      "ctrl+[",
      "ctrl+\\",
      "ctrl+]",
      "ctrl+^",
      "ctrl+_",
      "ctrl+?",
      "ctrl+space",
      "ctrl+2",
      "ctrl+7",
      "ctrl+8",
      "ctrl+9",
      "alt+a",
      "alt+z",
      "alt+[",
      "alt+space",
      "alt+/",
      "alt+enter",
    ];

    await sessionManager.sendKeys(sessionTmux, keyCorpus);
    await sessionManager.sendKeys(sessionPty, keyCorpus);

    const expectedTmux = keyCorpus.map((key) => {
      if (key.startsWith("ctrl+")) {
        const token = key.slice(5);
        if (token === "space") {
          return "C-Space";
        }
        return `C-${token}`;
      }
      if (key.startsWith("alt+")) {
        const token = key.slice(4);
        if (token === "space") {
          return "M-Space";
        }
        if (token === "enter") {
          return "M-Enter";
        }
        if (token.length === 1) {
          return `M-${token}`;
        }
        return `M-${token}`;
      }
      return key;
    });

    const ctrlMap: Record<string, string> = {
      a: "\x01",
      z: "\x1a",
      "[": "\x1b",
      "\\": "\x1c",
      "]": "\x1d",
      "^": "\x1e",
      _: "\x1f",
      "?": "\x7f",
      space: "\x00",
      "2": "\x00",
      "7": "\x1f",
      "8": "\x7f",
    };

    const expectedPty = keyCorpus.map((key) => {
      if (key.startsWith("ctrl+")) {
        const token = key.slice(5);
        return ctrlMap[token] ?? key;
      }
      if (key.startsWith("alt+")) {
        const token = key.slice(4);
        if (token === "space") {
          return "\x1b ";
        }
        if (token.length === 1) {
          return `\x1b${token}`;
        }
        return key;
      }
      return key;
    });

    expect(sentTmuxKeys).toEqual(expectedTmux);
    expect(sentPtyChunks).toEqual(expectedPty);
  });
});
