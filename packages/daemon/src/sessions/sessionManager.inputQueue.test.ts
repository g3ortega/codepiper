import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { EventBus } from "@codepiper/core";
import { Database } from "../db/db";
import { SessionManager } from "./sessionManager";
import type { PaneState, TmuxSession } from "./tmuxSession";
import { TmuxUnavailableError } from "./tmuxSessionProbe";

function fakeTerminal(parts: Partial<TmuxSession>) {
  return {
    closed: false,
    mode: "interactive",
    write: () => {},
    flush: async () => {},
    exitScrollMode: async () => {},
    sendKey: async () => {},
    readPaneState: async () => undefined,
    ...parts,
  } as unknown as TmuxSession;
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
      fakeTerminal({ write, sendKey, readPaneState: async () => "input" })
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
    const process = fakeTerminal({
      write(text: string) {
        writes.push(text);
      },
      async sendKey(key: string) {
        writes.push(key);
      },
    });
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
    let pane: "input" | "question" = "input";
    const terminal = fakeTerminal({
      readPaneState: async () => pane,
      write: (text) => void writes.push(text),
      sendKey: async (key) => void writes.push(key),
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

  it("never answers a question that only the screen shows with a composed prompt", async () => {
    const id = "approval";
    const typed: string[] = [];
    let pane: PaneState = "question";
    let next: PaneState = "field";
    const terminal = fakeTerminal({
      readPaneState: async () => pane,
      write: (text) => void typed.push(text),
      // Codex would take an Enter right after typed text as a new line.
      async pastePrompt(text) {
        typed.push(`paste ${text}`);
        pane = next;
      },
      sendKey: async (key) => void typed.push(key),
    });
    const now = new Date();
    const saved = { id, provider: "codex", cwd: "/tmp", createdAt: now, updatedAt: now } as const;
    sessionManager.registerSession({ ...saved, status: "RUNNING" }, terminal);
    const prompt = () => sessionManager.sendText(id, "2", { submit: true });
    await expect(prompt()).rejects.toMatchObject({ textDelivered: false });
    pane = "menu";
    await expect(prompt()).rejects.toMatchObject({ textDelivered: false });
    // A person at the live terminal can answer.
    await sessionManager.sendText(id, "y");
    expect(typed).toEqual(["y"]);
    pane = "field";
    next = "question";
    await expect(prompt()).rejects.toMatchObject({ textDelivered: true });
    expect(typed).toEqual(["y", "paste 2"]);
    pane = next = "field";
    await prompt();
    expect(typed.slice(2)).toEqual(["paste 2", "Enter"]);
  });

  it("warns that input can still arrive when tmux gives no answer", async () => {
    const id = "hung";
    const now = new Date();
    const saved = { id, provider: "codex", cwd: "/tmp", createdAt: now, updatedAt: now } as const;
    const flush = () => Promise.reject(new TmuxUnavailableError());
    sessionManager.registerSession(
      { ...saved, status: "RUNNING" },
      fakeTerminal({ flush, sendKey: flush })
    );
    await expect(sessionManager.sendText(id, "x")).rejects.toThrow("can still arrive");
    await expect(sessionManager.sendKeys(id, ["enter"])).rejects.toThrow("can still arrive");
  });

  it("says that the text arrived when tmux gives no answer before Enter", async () => {
    const id = "half";
    const now = new Date();
    const saved = { id, provider: "codex", cwd: "/tmp", createdAt: now, updatedAt: now } as const;
    const typed: string[] = [];
    let readable = false;
    const terminal = fakeTerminal({
      async readPaneState() {
        if (typed.length || !readable) throw new TmuxUnavailableError();
        return "input";
      },
      pastePrompt: async (text) => void typed.push(text),
      sendKey: async (key) => void typed.push(key),
    });
    sessionManager.registerSession({ ...saved, status: "RUNNING" }, terminal);
    const send = () => sessionManager.sendText(id, "x", { submit: true });
    await expect(send()).rejects.toThrow(TmuxUnavailableError);
    expect(typed).toEqual([]);
    readable = true;
    await expect(send()).rejects.toMatchObject({
      textDelivered: true,
      message: expect.stringContaining("tmux gave no answer"),
    });
    expect(typed).toEqual(["x"]);
  });

  it("does not press Enter after an intervening request or a workflow cancellation", async () => {
    const id = "interrupted";
    const writes: string[] = [];
    const controller = new AbortController();
    const process = fakeTerminal({
      write(text: string) {
        writes.push(text);
        if (text === "first") sessionManager.updateSessionStatus(id, "NEEDS_PERMISSION");
        else controller.abort();
      },
    });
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

    const terminal = fakeTerminal({
      sendKey: async (key) => {
        sentKeys.push(key);
        await Bun.sleep(key === "1" ? 20 : 1);
      },
    });

    sessionManager.registerSession(
      {
        id: sessionId,
        provider: "claude-code",
        cwd: "/tmp",
        status: "RUNNING",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      terminal
    );

    const first = sessionManager.sendKeys(sessionId, ["1", "enter"]);
    const second = sessionManager.sendKeys(sessionId, ["2", "enter"]);

    await Promise.all([first, second]);

    expect(sentKeys).toEqual(["1", "Enter", "2", "Enter"]);
  });

  it("serializes mixed sendKeys and sendText operations", async () => {
    const sessionId = "queue-mixed";
    const operations: string[] = [];

    const terminal = fakeTerminal({
      write: (text) => void operations.push(`text:${text}`),
      sendKey: async (key) => {
        operations.push(`key:${key}`);
        await Bun.sleep(20);
      },
    });

    sessionManager.registerSession(
      {
        id: sessionId,
        provider: "claude-code",
        cwd: "/tmp",
        status: "RUNNING",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      terminal
    );

    const first = sessionManager.sendKeys(sessionId, ["enter"]);
    const second = sessionManager.sendText(sessionId, "hello");

    await Promise.all([first, second]);

    expect(operations).toEqual(["key:Enter", "text:hello"]);
  });

  it("maps key names and modifier chords for tmux", async () => {
    const id = "queue-keymap";
    const sentKeys: string[] = [];
    sessionManager.registerSession(
      {
        id,
        provider: "claude-code",
        cwd: "/tmp",
        status: "RUNNING",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      fakeTerminal({ sendKey: async (key) => void sentKeys.push(key) })
    );
    const expected = {
      backspace: "BSpace",
      home: "Home",
      end: "End",
      pageup: "PageUp",
      pagedown: "PageDown",
      insert: "IC",
      f5: "F5",
      "ctrl+a": "C-a",
      "ctrl+l": "C-l",
      "ctrl+z": "C-z",
      "ctrl+[": "C-[",
      "ctrl+\\": "C-\\",
      "ctrl+]": "C-]",
      "ctrl+^": "C-^",
      "ctrl+_": "C-_",
      "ctrl+?": "C-?",
      "ctrl+space": "C-Space",
      "ctrl+2": "C-2",
      "ctrl+7": "C-7",
      "ctrl+8": "C-8",
      "ctrl+9": "C-9",
      "alt+a": "M-a",
      "alt+x": "M-x",
      "alt+z": "M-z",
      "alt+[": "M-[",
      "alt+space": "M-Space",
      "alt+/": "M-/",
      "alt+enter": "M-Enter",
    };

    await sessionManager.sendKeys(id, Object.keys(expected));

    expect(sentKeys).toEqual(Object.values(expected));
  });
});
