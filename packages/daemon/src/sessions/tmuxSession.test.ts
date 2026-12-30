import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { EventBus } from "@codepiper/core";
import { createServer } from "../api/server";
import { WS_MAX_PTY_PASTE_BYTES } from "../api/ws";
import { Database } from "../db/db";
import { SessionManager } from "./sessionManager";
import { paneState, type TerminalCursor, TmuxSession } from "./tmuxSession";
import {
  hasTmuxSession,
  listTmuxPanes,
  runTmuxClient,
  TmuxUnavailableError,
} from "./tmuxSessionProbe";

// Screens recorded from Claude Code 2.1.358, Codex 0.150 and 0.180, and OpenCode 2.3.
describe("what Enter would do in a pane", () => {
  const rule = "─".repeat(40);
  const past = "1. Fix the total\n  2. Add a test\n\n⏺ Done.\n";
  const field = (text: string) => `${rule}\n${text}\n${rule}\n  ? for shortcuts\n`;
  const state = (provider: string, screen: string, row: number, x: number, cursor = 1) =>
    paneState(provider, `${screen}1:0:${cursor}:${row}:${x}\n`);
  const claude = (screen: string, row: number, x: number) =>
    state("claude-code", screen, row, x, 0);

  test("finds the message field below numbered prompts, and in one that is being sent", () => {
    expect(claude(field("❯\u00a0"), 1, 2)).toBe("input");
    expect(claude(`❯ ${past}${field("❯\u00a0")}`, 5, 2)).toBe("input");
    expect(claude(field("❯ 1. Fix the total\n  2. Add a test"), 2, 15)).toBe("field");
    expect(claude(field("! ls -la"), 1, 8)).toBe("field");
    expect(claude(`${field("❯\u00a0")}${rule}\n  my status line\n`, 1, 2)).toBe("input");
    expect(state("codex", `› ${past}${field("› Ask Codex to do anything")}`, 5, 2)).toBe("input");
    expect(state("codex", `› ${past}\n› Ask Codex\n\n  gpt-5.5\n`, 5, 2)).toBe("input");
    expect(state("codex", "\n› 1. Fix the total\n  2. Add a test\n\n", 2, 15)).toBe("field");
    expect(state("opencode", "  ┃\n  ┃  Ask anything\n  ╹▀▀▀▀▀▀▀▀\n  ~/work\n", 1, 5)).toBe(
      "field"
    );
    // tmux before 3.7 leaves the first value empty, and a program can still be starting.
    expect(paneState("claude-code", `${field("❯\u00a0")}:0:0:1:2`)).toBe("input");
    expect(paneState("claude-code", `${field("❯\u00a0")}0:0:0:1:2`)).toBeUndefined();
  });

  test("finds the message field when a small pane shows only a part of it", () => {
    const more = `─── ↑ 11 more ${"─".repeat(26)}`;
    const titles = [" a-rather-long-name-for-this-… ─", "── a name that nearly fits ─"];
    const text = "  it drops the last row of the file.\n  Please look at the";
    expect(claude(`❯ ${past}${more}\n${text}\n${rule}\n  ? for shortcuts\n`, 8, 20)).toBe("field");
    expect(claude(`${more}\n${text}\n`, 1, 2)).toBe("field");
    expect(claude(`─── ↑ 1 more ─── a-name ─\n${text}\n${rule}\n`, 2, 20)).toBe("field");
    expect(claude(`─── ↑ 11 more  a-rather-long-na… ─\n${text}\n${rule}\n`, 2, 20)).toBe("field");
    for (const title of titles)
      expect(claude(`❯ ${past}${title}\n❯\u00a0\n${rule}\n`, 5, 2)).toBe("input");
    expect(claude(`${rule}\n❯\u00a0\n`, 1, 2)).toBe("input");
    expect(claude(`${rule}\n❯ Fix it\n`, 1, 8)).toBe("field");
    expect(claude(`${rule}\n❯ 1. Yes\n  2. No\n`, 1, 1)).toBe("question");

    const quoted = "› It asks me this\n  › 1. Yes\n    2. No\n  what now?";
    expect(state("codex", `› ${past}\n${rule}\n${quoted}\n${rule}\n`, 9, 11)).toBe("field");

    const box = "  ┃\n  ┃  Please look at the parser and tell\n  ┃  me why it drops the last row";
    expect(state("opencode", `\n${box}\n`, 3, 30)).toBe("field");
    expect(state("opencode", `\n${box}\n  ┃\n`, 3, 30)).toBe("field");
    const custom = "  ┃  Which one?\n  ┃  1. One\n  ┃  2. Type your own answer\n  ┃     mine";
    expect(state("opencode", `${custom}\n`, 3, 12)).toBe("menu");
    // The choices of a long question are below the pane.
    const long = "  ┃  Questions\n  ┃\n  ┃  Which of these should the parser do with\n  ┃  a row";
    expect(state("opencode", `${long}\n`, 3, 12)).toBe("menu");
  });

  test("tells a question or a menu from the message field that it replaces", () => {
    const approval = "Proceed?\n› 1. Yes, proceed (y)\n  2. No (esc)\n\n";
    expect(claude("Trust folder?\n❯ 1. Yes\n  2. No\n\n", 3, 0)).toBe("question");
    expect(claude(`❯ ${past}${rule}\n Bash command\n ❯ 1. Yes\n   2. No\n`, 7, 1)).toBe("question");
    expect(claude("  Resume session\n\n  ❯ Fix the total\n", 2, 2)).toBe("menu");
    expect(state("codex", approval, 5, 1, 0)).toBe("question");
    // Codex can take a note for a question. The cursor is then in a field of the question.
    const notes = `› ASK\n\n  › 1. One\n    2. Two\n  ${rule}\n  › Add notes\n  ${rule}\n`;
    expect(state("codex", notes, 5, 4)).toBe("question");
    const permission = "  ┃  △ Permission required\n  ┃   Allow once   Reject\n";
    expect(state("opencode", permission, 0, 2, 0)).toBe("menu");
    expect(claude("▔▔▔▔▔▔▔▔\n  Select model\n    1. Default\n", 3, 0)).toBe("menu");
  });

  test("sees that OpenCode has the cursor in a dialog or in the shell beside its field", () => {
    const edge = "  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀";
    const field = `  ┃  Say hello\n\n  ┃\n  ┃  Build\n${edge}`;
    expect(state("opencode", `${field}\n`, 2, 5)).toBe("field");
    expect(state("opencode", `  Themes\n  Search\n${field}\n`, 1, 5)).toBe("menu");
    const shell = `  ┃  Say hello          sh-3.2$\n\n  ┃                     ls\n${edge}   sh-3.2$\n`;
    expect(state("opencode", shell, 0, 32)).toBe("menu");
    expect(state("opencode", shell, 2, 26)).toBe("menu");
  });

  test("says nothing about a pane that is dead, unread or shows another program", () => {
    for (const status of ["", "1:1:0:1:2"])
      expect(paneState("claude-code", field("❯\u00a0") + status)).toBeUndefined();
    expect(state("codex", "ready\nack 1\n", 2, 0)).toBeUndefined();
  });
});

/** The whole scrollback of a terminal. */
async function history({ target }: TmuxSession) {
  const args = ["capture-pane", "-t", target, "-p", "-S", "-", "-e", "-J"];
  const read = await runTmuxClient(args, 10_000);
  if (read?.code !== 0) throw new Error("tmux did not show the pane");
  return read.stdout;
}

async function waitForCondition(
  predicate: () => boolean | Promise<boolean>,
  options?: { timeoutMs?: number; intervalMs?: number }
): Promise<boolean> {
  const timeoutMs = options?.timeoutMs ?? 15_000;
  const intervalMs = options?.intervalMs ?? 50;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (await predicate()) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  return predicate();
}

describe("TmuxSession", () => {
  setDefaultTimeout(20_000);
  let sessions: TmuxSession[] = [];
  let testDir: string;
  let savedEnv: Record<string, string | undefined>;
  let restoreSpawn: () => void;

  beforeEach(async () => {
    testDir = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "cp-tmux-")));
    savedEnv = Object.fromEntries(
      ["TMUX", "TMUX_TMPDIR", "HOME", "PATH"].map((key) => [key, process.env[key]])
    );
    delete process.env.TMUX;
    process.env.TMUX_TMPDIR = testDir;
    process.env.HOME = testDir;

    // Bun can inherit its startup environment when spawn has no explicit env.
    // Only real tmux calls in this suite may use the fixture socket and PATH.
    const isolatedSpawn = new Proxy(Bun.spawn, {
      apply(target, receiver, args) {
        if (args[0]?.[0] === "tmux") {
          args[1] = { ...args[1], env: { ...process.env } };
        }
        return Reflect.apply(target, receiver, args);
      },
    });
    const spy = spyOn(Bun, "spawn").mockImplementation(isolatedSpawn);
    restoreSpawn = () => spy.mockRestore();
  });

  afterEach(async () => {
    try {
      for (const session of sessions) {
        if (!session.closed) await session.kill("SIGKILL");
      }
    } finally {
      sessions = [];
      restoreSpawn();
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await fs.rm(testDir, { recursive: true, force: true });
    }
  });

  async function traceTmux(failure: "first" | "always" | "after-launch" | "none") {
    const real = Bun.which("tmux");
    if (!real) throw new Error("tmux is required");
    await fs.symlink(real, path.join(testDir, "real-tmux"));
    const wrapper = `#!/bin/sh
set -eu
dir=\${0%/*}
echo "$1" >> "$dir/calls"
case "${failure}:$1" in
  first:new-session)
    if test ! -f "$dir/retried"; then
      touch "$dir/retried"
      echo 'server exited unexpectedly' >&2
      exit 1
    fi ;;
  always:new-session)
    echo 'server exited unexpectedly' >&2
    exit 1 ;;
  first:kill-session)
    "$dir/real-tmux" "$@"
    touch "$dir/removed"
    exit 0 ;;
  after-launch:respawn-pane)
    "$dir/real-tmux" "$@"
    echo 'server exited unexpectedly' >&2
    exit 1 ;;
esac
exec "$dir/real-tmux" "$@"
`;
    await fs.writeFile(path.join(testDir, "tmux"), wrapper, { mode: 0o700 });
    process.env.PATH = `${testDir}:${process.env.PATH}`;
    return async () => (await fs.readFile(path.join(testDir, "calls"), "utf8")).trim().split("\n");
  }

  test("reads the screen again after a cut-off answer, and while OpenCode draws", async () => {
    // The lower edge of the field is below the last row.
    const field = "\\033[?2004h  ┃  Hello\\n  ┃\\n  ┃  Build\\033[2A\\033[11G";
    const session = new TmuxSession({
      sessionName: "read-again",
      command: ["sh", "-c", `printf '${field}'; exec sleep 60`],
      rows: 3,
      cwd: testDir,
      env: {},
    });
    sessions.push(session);
    await session.create();
    const state = () => session.readPaneState("opencode");
    expect(await waitForCondition(async () => (await state()) === "field")).toBe(true);
    // Each line changes one answer of tmux.
    const edits = path.join(testDir, "edits");
    const real = Bun.which("tmux");
    const wrapper = `#!/bin/sh
case "$*" in *cursor_y*) test -s "${edits}" || exec "${real}" "$@" ;; *) exec "${real}" "$@" ;; esac
edit=$(head -1 "${edits}")
sed -i.bak 1d "${edits}"
"${real}" "$@" | sed -E "\\$$edit"
`;
    await fs.writeFile(path.join(testDir, "tmux"), wrapper, { mode: 0o700 });
    process.env.PATH = `${testDir}:${process.env.PATH}`;
    const cut = "s/[0-9]+:[0-9]+$//\n";
    const hidden = "s/:1:([0-9]+:[0-9]+)$/:0:\\1/\n";
    await fs.writeFile(edits, cut + hidden + cut + hidden);
    expect(await state()).toBe("field");
    expect(await fs.readFile(edits, "utf8")).toBe("");
    await fs.writeFile(edits, cut.repeat(3));
    await expect(state()).rejects.toThrow(TmuxUnavailableError);
    await fs.writeFile(edits, hidden.repeat(9));
    expect(await state()).toBe("menu");
  });

  describe("Session Creation", () => {
    test("retries a retiring server before launching an immediate command exactly once", async () => {
      const calls = await traceTmux("first");
      const exits: number[] = [];
      let removedBeforeExit = false;
      const session = new TmuxSession({
        sessionName: "retry-once",
        command: ["sh", "-c", "echo once >> launches; exit 42"],
        cwd: testDir,
        env: {},
        onExit: (code) => {
          removedBeforeExit = existsSync(path.join(testDir, "removed"));
          exits.push(code);
        },
      });
      sessions.push(session);
      await session.create();
      expect(await waitForCondition(() => session.closed)).toBe(true);
      expect(exits).toEqual([42]);
      expect(removedBeforeExit).toBe(true);
      expect(await fs.readFile(path.join(testDir, "launches"), "utf8")).toBe("once\n");
      const commands = await calls();
      expect(commands.filter((action) => action === "new-session")).toHaveLength(2);
      expect(commands.filter((action) => action === "respawn-pane")).toHaveLength(1);
    });

    test("gives up on a server that hangs, and reads it again once it answers", async () => {
      const session = new TmuxSession({
        sessionName: "hangs",
        command: ["sleep", "60"],
        cwd: testDir,
        env: {},
      });
      sessions.push(session);
      await session.create();
      const info = await runTmuxClient(["display-message", "-p", "#{pid}"], 10_000);
      const server = Number(info?.stdout);
      expect(server).toBeGreaterThan(1);
      process.kill(server, "SIGSTOP");
      // Never leave it stopped, also when a call below does not return.
      const resume = setTimeout(() => process.kill(server, "SIGCONT"), 10_000);
      try {
        const began = performance.now();
        expect(await runTmuxClient(["list-sessions"], 300)).toBeNull();
        expect(await hasTmuxSession("hangs")).toBeNull();
        expect(performance.now() - began).toBeLessThan(10_000);
      } finally {
        clearTimeout(resume);
        process.kill(server, "SIGCONT");
      }
      expect(await waitForCondition(() => hasTmuxSession("hangs").then(Boolean))).toBe(true);
    }, 30_000);

    test("bounds retries if no server can reserve a pane", async () => {
      const calls = await traceTmux("always");
      const session = new TmuxSession({
        sessionName: "no-server",
        command: ["sleep", "60"],
        cwd: testDir,
        env: {},
      });
      sessions.push(session);
      await expect(session.create()).rejects.toThrow("server exited unexpectedly");
      expect(await calls()).toEqual(["new-session", "new-session", "new-session"]);
    });

    test("cleans up a lost launch reply without running the command twice", async () => {
      const calls = await traceTmux("after-launch");
      const session = new TmuxSession({
        sessionName: "lost-reply",
        command: ["sleep", "60"],
        cwd: testDir,
        env: {},
      });
      sessions.push(session);
      await expect(session.create()).rejects.toThrow("server exited unexpectedly");
      const commands = await calls();
      expect(commands.filter((action) => action === "new-session")).toHaveLength(1);
      expect(commands.filter((action) => action === "respawn-pane")).toHaveLength(1);
      expect(commands.at(-1)).toBe("kill-session");
      const probe = Bun.spawn(["tmux", "has-session", "-t", "=lost-reply"], {
        stdout: "ignore",
        stderr: "ignore",
      });
      expect(await probe.exited).toBe(1);
    });

    test("creates session with correct name", async () => {
      const sessionName = `test-create-${randomUUID().slice(0, 8)}`;
      const session = new TmuxSession({
        sessionName,
        command: ["sleep", "3600"],
        cwd: testDir,
        env: {},
      });
      sessions.push(session);

      await session.create();

      expect(session.closed).toBe(false);
      expect(session.pid).toBeGreaterThan(0);

      // Verify session exists in tmux
      const proc = Bun.spawn(["tmux", "has-session", "-t", sessionName], {
        stdout: "ignore",
        stderr: "ignore",
      });
      const exitCode = await proc.exited;
      expect(exitCode).toBe(0);
    });

    test("sets working directory correctly", async () => {
      const sessionName = `test-cwd-${randomUUID().slice(0, 8)}`;
      let output = "";

      const session = new TmuxSession({
        sessionName,
        command: ["bash"],
        cwd: testDir,
        env: {},
        onData: (data) => {
          output += data;
        },
      });
      sessions.push(session);

      await session.create();
      await new Promise((resolve) => setTimeout(resolve, 500));

      // Send pwd command
      await session.sendKey("pwd");
      await session.sendKey("Enter");
      await waitForCondition(() => output.includes(testDir));
      expect(output).toContain(testDir);
    });

    test("passes environment variables", async () => {
      const sessionName = `test-env-${randomUUID().slice(0, 8)}`;
      const testValue = `test-value-${randomUUID().slice(0, 8)}`;
      let output = "";

      const session = new TmuxSession({
        sessionName,
        command: ["bash"],
        cwd: testDir,
        env: { TEST_VAR: testValue },
        onData: (data) => {
          output += data;
        },
      });
      sessions.push(session);

      await session.create();
      await new Promise((resolve) => setTimeout(resolve, 500));

      // Check environment variable
      await session.sendKey("echo $TEST_VAR");
      await session.sendKey("Enter");
      const foundInStream = await waitForCondition(() => output.includes(testValue));
      if (!foundInStream) {
        output = await history(session);
      }
      expect(output).toContain(testValue);
    });

    test("does not inherit unrelated parent environment variables", async () => {
      const sessionName = `test-env-isolation-${randomUUID().slice(0, 8)}`;
      const varName = `CODEPIPER_TEST_SECRET_${randomUUID().slice(0, 8).toUpperCase()}`;
      const varValue = `secret-${randomUUID().slice(0, 8)}`;
      const previous = process.env[varName];
      let output = "";

      process.env[varName] = varValue;

      try {
        const session = new TmuxSession({
          sessionName,
          command: ["bash"],
          cwd: testDir,
          env: {},
          onData: (data) => {
            output += data;
          },
        });
        sessions.push(session);

        await session.create();
        await new Promise((resolve) => setTimeout(resolve, 500));

        await session.sendKey(`printenv ${varName} || echo __MISSING__`);
        await session.sendKey("Enter");
        const foundMissing = await waitForCondition(() => output.includes("__MISSING__"));
        if (!foundMissing) {
          output = await history(session);
        }
        expect(output).toContain("__MISSING__");
        expect(output).not.toContain(varValue);
      } finally {
        if (previous === undefined) {
          delete process.env[varName];
        } else {
          process.env[varName] = previous;
        }
      }
    });

    test("throws error when session creation fails", async () => {
      // Create a real session first, then try to create a duplicate (guaranteed failure)
      const calls = await traceTmux("none");
      const dupName = `test-dup-${randomUUID().slice(0, 8)}`;
      const first = new TmuxSession({
        sessionName: dupName,
        command: ["sleep", "3600"],
        cwd: testDir,
        env: {},
      });
      sessions.push(first);
      await first.create();

      const duplicate = new TmuxSession({
        sessionName: dupName,
        command: ["sleep", "3600"],
        cwd: testDir,
        env: {},
      });
      await expect(duplicate.create()).rejects.toThrow("duplicate session");
      expect(first.closed).toBe(false);
      expect(await history(first)).toBeString();
      expect((await calls()).filter((action) => action === "new-session")).toHaveLength(2);
      expect((await calls()).filter((action) => action === "respawn-pane")).toHaveLength(1);
    });
  });

  describe("Input/Output", () => {
    test("multi-line prompts use bracketed paste when requested by the program", async () => {
      const session = new TmuxSession({
        sessionName: `test-prompt-${randomUUID()}`,
        command: [
          "sh",
          "-c",
          "stty raw -echo && printf '\\033[?2004h' && touch ready && exec cat > input",
        ],
        cwd: testDir,
        env: {},
      });
      sessions.push(session);
      await session.create();
      expect(await waitForCondition(() => existsSync(path.join(testDir, "ready")))).toBe(true);
      const prompt = "Checklist:\n保存\nDo not submit;";
      await session.pastePrompt(prompt);
      const expected = `\x1b[200~${prompt}\x1b[201~`;
      expect(
        await waitForCondition(
          async () => (await Bun.file(path.join(testDir, "input")).text()) === expected
        )
      ).toBe(true);
    });

    test("WebSocket text, Enter and a 2 MiB multibyte paste reach the real pane in order", async () => {
      const id = randomUUID();
      const session = new TmuxSession({
        sessionName: `codepiper-${id}`,
        command: ["sh", "-c", "stty raw -echo && touch ready && exec cat > input"],
        cwd: testDir,
        env: {},
      });
      sessions.push(session);
      await session.create();
      expect(await waitForCondition(() => existsSync(path.join(testDir, "ready")))).toBe(true);

      const db = new Database(":memory:");
      const events = new EventBus();
      const manager = new SessionManager(db, events);
      let server: Awaited<ReturnType<typeof createServer>> | undefined;
      let socket: WebSocket | undefined;
      try {
        await db.init();
        db.createSession({ id, provider: "codex", cwd: testDir, status: "RUNNING" });
        const handle = db.getSession(id);
        if (!handle) throw new Error("Missing fixture session");
        manager.registerSession(handle, session);
        server = await createServer(path.join(testDir, "ws.sock"), manager, db, events);
        socket = new WebSocket(`ws://127.0.0.1:${server.wsPort}/ws`);
        const replies: string[] = [];
        socket.onmessage = ({ data }) => replies.push(JSON.parse(data).op);
        await once(socket, "open", { signal: AbortSignal.timeout(3000) });

        const send = (op: string, requestId: string, payload: Record<string, unknown>) =>
          socket?.send(JSON.stringify({ op, requestId, sessionId: id, ...payload }));
        send("pty_input", "text", { data: "-ready" });
        send("pty_key", "key1", { key: "enter" });

        // Odd chunk boundaries split some UTF-16 surrogate pairs as a browser may do.
        const paste = `${"🌍".repeat((WS_MAX_PTY_PASTE_BYTES - 8) / 4)}é\n\t\r\x1b;\0`;
        const chunkSize = 8191;
        const chunkCount = Math.ceil(paste.length / chunkSize);
        for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex++) {
          send("pty_paste", "paste", {
            chunkIndex,
            chunkCount,
            data: paste.slice(chunkIndex * chunkSize, (chunkIndex + 1) * chunkSize),
          });
        }
        send("pty_key", "key2", { key: "enter" });

        expect(await waitForCondition(() => replies.length >= 4, { timeoutMs: 8000 })).toBe(true);
        expect(replies).toEqual(["pty_input_ack", "pty_key_ack", "pty_paste_ack", "pty_key_ack"]);
        const expected = Buffer.from(`-ready\r${paste}\r`);
        const file = path.join(testDir, "input");
        // tmux acknowledges before the application finishes reading its PTY.
        let lastSize = 0;
        let lastProgress = Date.now();
        await waitForCondition(
          async () => {
            const { size } = await fs.stat(file);
            if (size > lastSize) {
              lastSize = size;
              lastProgress = Date.now();
            }
            return size >= expected.length || Date.now() - lastProgress >= 15_000;
          },
          { timeoutMs: 45_000 }
        );
        const received = await fs.readFile(file);
        expect(received.length).toBe(expected.length);
        expect(received.equals(expected)).toBe(true);
        expect(db.getPolicyDecisionsBySessionId(id)).toHaveLength(4);

        const list = Bun.spawn(["tmux", "list-buffers", "-F", "#{buffer_name}"], {
          stdout: "pipe",
        });
        expect(await list.exited).toBe(0);
        expect(await new Response(list.stdout).text()).toBe("");
      } finally {
        socket?.close();
        if (server) await server.stop();
        else db.close();
      }
    }, 60_000);

    test("a missing paste target leaves unrelated tmux buffers intact", async () => {
      const config = { command: ["sleep", "60"], cwd: testDir, env: {} };
      const keeper = new TmuxSession({ ...config, sessionName: "pane-other" });
      sessions.push(keeper);
      await keeper.create();
      const marker = Bun.spawn(["tmux", "set-buffer", "-b", "keep", "marker"]);
      expect(await marker.exited).toBe(0);

      const missing = new TmuxSession({ ...config, sessionName: "pane" });
      missing.write("x".repeat(8192));
      await expect(missing.flush()).rejects.toThrow("tmux load-buffer failed");
      const list = Bun.spawn(["tmux", "list-buffers", "-F", "#{buffer_name}"], { stdout: "pipe" });
      expect(await list.exited).toBe(0);
      expect((await new Response(list.stdout).text()).trim()).toBe("keep");
    });

    test("sends text and captures output", async () => {
      const sessionName = `test-io-${randomUUID().slice(0, 8)}`;
      let output = "";

      const session = new TmuxSession({
        sessionName,
        command: ["bash"],
        cwd: testDir,
        env: {},
        onData: (data) => {
          output += data;
        },
      });
      sessions.push(session);

      await session.create();
      await new Promise((resolve) => setTimeout(resolve, 500));

      // The echoed command cannot contain this marker until Enter runs it.
      session.write("printf '%s%s\\n' ordered complete");
      await session.sendKey("Enter");
      expect(await waitForCondition(() => output.includes("orderedcomplete"))).toBe(true);
    });

    test("handles UTF-8 multibyte characters", async () => {
      const sessionName = `test-utf8-${randomUUID().slice(0, 8)}`;
      let output = "";

      const session = new TmuxSession({
        sessionName,
        command: ["bash"],
        cwd: testDir,
        env: {},
        onData: (data) => {
          output += data;
        },
      });
      sessions.push(session);

      await session.create();
      await new Promise((resolve) => setTimeout(resolve, 500));

      // Test emoji, Chinese, and special characters
      const testStrings = ["echo 🚀", "echo 你好", "echo café"];

      for (const str of testStrings) {
        output = ""; // Reset
        await session.sendKey(str);
        await session.sendKey("Enter");
        await new Promise((resolve) => setTimeout(resolve, 500));

        expect(output).toContain(str.replace("echo ", ""));
      }
    });

    test("batches rapid writes", async () => {
      const sessionName = `test-batch-${randomUUID().slice(0, 8)}`;
      let output = "";

      const session = new TmuxSession({
        sessionName,
        command: ["bash"],
        cwd: testDir,
        env: {},
        onData: (data) => {
          output += data;
        },
      });
      sessions.push(session);

      await session.create();
      await new Promise((resolve) => setTimeout(resolve, 500));

      // Send 100 characters rapidly
      const chars = "a".repeat(100);
      for (const char of chars) {
        session.write(char);
      }

      // Flush and send Enter
      session.flush();
      await new Promise((resolve) => setTimeout(resolve, 150));
      await session.sendKey("Enter");
      await new Promise((resolve) => setTimeout(resolve, 500));

      // Normalize tmux-wrapped prompt output (e.g. "\n<" continuation markers on narrow terminals)
      const normalizedOutput = output
        .replace(/\r/g, "")
        .replace(/\n[<>]/g, "")
        .replace(/\n/g, "");

      // Should see all 100 characters echoed, even if wrapped in pane rendering
      expect(normalizedOutput).toContain(chars);
    });

    test("throws error when writing to closed session", async () => {
      const sessionName = `test-write-closed-${randomUUID().slice(0, 8)}`;
      const session = new TmuxSession({
        sessionName,
        command: ["sleep", "0.1"],
        cwd: testDir,
        env: {},
      });
      sessions.push(session);

      await session.create();
      await session.kill("SIGKILL");
      await new Promise((resolve) => setTimeout(resolve, 200));

      expect(() => session.write("test")).toThrow("Cannot write to closed tmux session");
    });

    test("captures cursor moves for both characters and spaces", async () => {
      const sessionName = `test-cursor-coherent-${randomUUID().slice(0, 8)}`;
      let lastCursor: TerminalCursor | null = null;

      const waitForCursor = async (
        predicate: (cursor: TerminalCursor) => boolean,
        timeoutMs = 3000
      ): Promise<TerminalCursor> => {
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
          if (lastCursor && predicate(lastCursor)) {
            return lastCursor;
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        throw new Error("Timed out waiting for cursor update");
      };

      const session = new TmuxSession({
        sessionName,
        command: ["bash"],
        cwd: testDir,
        env: {},
        onData: (_data, cursor) => {
          if (cursor) {
            lastCursor = cursor;
          }
        },
      });
      sessions.push(session);

      await session.create();
      await new Promise((resolve) => setTimeout(resolve, 600));

      const base = await waitForCursor(() => true);

      session.write("a");
      session.flush();
      const afterChar = await waitForCursor(
        (cursor) => cursor.y > base.y || (cursor.y === base.y && cursor.x >= base.x + 1)
      );

      session.write(" ");
      session.flush();
      const afterSpace = await waitForCursor(
        (cursor) =>
          cursor.y > afterChar.y || (cursor.y === afterChar.y && cursor.x >= afterChar.x + 1)
      );

      expect(afterChar.visible).toBe(true);
      expect(afterSpace.visible).toBe(true);
    });
  });

  describe("Special Keys", () => {
    test("sends Enter key correctly", async () => {
      const sessionName = `test-enter-${randomUUID().slice(0, 8)}`;
      let output = "";

      const session = new TmuxSession({
        sessionName,
        command: ["bash"],
        cwd: testDir,
        env: {},
        onData: (data) => {
          output += data;
        },
      });
      sessions.push(session);

      await session.create();
      await new Promise((resolve) => setTimeout(resolve, 500));

      session.write("echo test");
      await session.sendKey("Enter");
      await new Promise((resolve) => setTimeout(resolve, 500));

      expect(output).toContain("test");
    });

    test("sends Ctrl+C correctly", async () => {
      const sessionName = `test-ctrlc-${randomUUID().slice(0, 8)}`;
      let _exitCode: number | undefined;

      const session = new TmuxSession({
        sessionName,
        command: ["sleep", "3600"],
        cwd: testDir,
        env: {},
        onExit: (code) => {
          _exitCode = code;
        },
      });
      sessions.push(session);

      await session.create();
      await new Promise((resolve) => setTimeout(resolve, 500));

      // Send Ctrl+C
      await session.sendKey("C-c");
      await waitForCondition(() => session.closed);

      expect(session.closed).toBe(true);
    });
  });

  describe("Exit Detection", () => {
    test("detects normal exit", async () => {
      const sessionName = `test-exit-${randomUUID().slice(0, 8)}`;
      let exitCode: number | undefined;
      let _exitSignal: string | null | undefined;

      const session = new TmuxSession({
        sessionName,
        command: ["bash", "-c", "sleep 0.5 && exit 0"],
        cwd: testDir,
        env: {},
        onExit: (code, signal) => {
          exitCode = code;
          _exitSignal = signal;
        },
      });
      sessions.push(session);

      await session.create();
      await waitForCondition(() => session.closed);

      expect(session.closed).toBe(true);
      expect(exitCode).toBe(0);
    });

    test("detects command failure exit", async () => {
      const sessionName = `test-fail-exit-${randomUUID().slice(0, 8)}`;
      const exits: number[] = [];

      const session = new TmuxSession({
        sessionName,
        command: ["bash", "-c", "sleep 0.3 && exit 42"],
        cwd: testDir,
        env: {},
        onExit: (code) => exits.push(code),
      });
      sessions.push(session);

      await session.create();
      await waitForCondition(() => session.closed);

      expect(session.closed).toBe(true);
      expect(exits).toEqual([42]);
    });
  });

  describe("Session Control", () => {
    test("kills session on demand with SIGTERM", async () => {
      const sessionName = `test-kill-term-${randomUUID().slice(0, 8)}`;
      let exitCalled = false;

      const session = new TmuxSession({
        sessionName,
        command: ["sleep", "3600"],
        cwd: testDir,
        env: {},
        onExit: () => {
          exitCalled = true;
        },
      });
      sessions.push(session);

      await session.create();
      expect(session.closed).toBe(false);

      await session.kill("SIGTERM");

      expect(session.closed).toBe(true);
      expect(exitCalled).toBe(true);
    });

    test("kills session on demand with SIGKILL", async () => {
      const sessionName = `test-kill-kill-${randomUUID().slice(0, 8)}`;
      const session = new TmuxSession({
        sessionName,
        command: ["sleep", "3600"],
        cwd: testDir,
        env: {},
      });
      sessions.push(session);

      await session.create();
      await session.kill("SIGKILL");

      expect(session.closed).toBe(true);

      // Verify session no longer exists in tmux
      const proc = Bun.spawn(["tmux", "has-session", "-t", sessionName], {
        stdout: "ignore",
        stderr: "ignore",
      });
      const exitCode = await proc.exited;
      expect(exitCode).toBe(1); // Session should not exist
    });

    test("calling kill twice is safe (idempotent)", async () => {
      const sessionName = `test-kill-idempotent-${randomUUID().slice(0, 8)}`;
      const session = new TmuxSession({
        sessionName,
        command: ["sleep", "3600"],
        cwd: testDir,
        env: {},
      });
      sessions.push(session);

      await session.create();
      await session.kill("SIGKILL");

      // Second kill should not throw — just await and verify it resolves
      await session.kill("SIGKILL");
      expect(session.closed).toBe(true);
    });

    test("resizes session correctly", async () => {
      const sessionName = `test-resize-${randomUUID().slice(0, 8)}`;
      const session = new TmuxSession({
        sessionName,
        command: ["bash"],
        cwd: testDir,
        env: {},
        cols: 80,
        rows: 24,
      });
      sessions.push(session);

      await session.create();

      // Resize to larger
      await session.resize(120, 40);

      // Verify resize (check tmux pane dimensions)
      const proc = Bun.spawn(
        ["tmux", "display-message", "-t", sessionName, "-p", "#{pane_width}x#{pane_height}"],
        { stdout: "pipe" }
      );
      const output = await new Response(proc.stdout).text();

      expect(output.trim()).toBe("120x40");
    });

    test("adoption preserves the live window and applies only the last deferred resize", async () => {
      const calls = await traceTmux("none");
      const options = { sessionName: "window-recovery", cwd: testDir, command: ["bash"], env: {} };
      const running = new TmuxSession(options);
      sessions.push(running);
      await running.create();
      await running.resize(180, 50);
      running.detach();

      const outputLogPath = path.join(testDir, "adopted", "output.log");
      const adopted = new TmuxSession({ ...options, onData: () => {}, outputLogPath });
      sessions.push(adopted);
      await adopted.adopt();
      const resizes = async () =>
        (await calls()).filter((command) => command === "resize-window").length;
      await adopted.enterScrollMode();
      await adopted.exitScrollMode();
      expect(await adopted.getTerminalInfo()).toMatchObject({ cols: 180, rows: 50 });
      expect(await resizes()).toBe(1);
      await adopted.enterScrollMode();
      await adopted.resize(140, 37);
      await adopted.resize(142, 38);
      expect(await resizes()).toBe(1);
      await adopted.exitScrollMode();
      expect(await resizes()).toBe(2);
      expect(await adopted.getTerminalInfo()).toMatchObject({ cols: 142, rows: 38 });
      adopted.write("printf 'snapshot-%s\\n' 42");
      await adopted.flush();
      await adopted.sendKey("Enter");
      expect(
        await waitForCondition(async () =>
          (await fs.readFile(outputLogPath, "utf8")).includes("snapshot-42")
        )
      ).toBe(true);
    }, 15000);

    test("throws error when resizing closed session", async () => {
      const sessionName = `test-resize-closed-${randomUUID().slice(0, 8)}`;
      const session = new TmuxSession({
        sessionName,
        command: ["sleep", "0.1"],
        cwd: testDir,
        env: {},
      });
      sessions.push(session);

      await session.create();
      await session.kill("SIGKILL");

      await expect(session.resize(80, 24)).rejects.toThrow();
    });
  });

  describe("Output Capture", () => {
    test("the pane has the current content", async () => {
      const sessionName = `test-capture-${randomUUID().slice(0, 8)}`;
      const session = new TmuxSession({
        sessionName,
        command: ["bash"],
        cwd: testDir,
        env: {},
      });
      sessions.push(session);

      await session.create();
      await new Promise((resolve) => setTimeout(resolve, 500));

      // Send a command
      await session.sendKey("echo unique-test-string-12345");
      await session.sendKey("Enter");
      await new Promise((resolve) => setTimeout(resolve, 500));

      const content = await history(session);

      expect(content).toContain("unique-test-string-12345");
    });

    test("the history of the pane has the scrollback", async () => {
      const sessionName = `test-scrollback-${randomUUID().slice(0, 8)}`;
      const session = new TmuxSession({
        sessionName,
        command: ["bash"],
        cwd: testDir,
        env: {},
      });
      sessions.push(session);

      await session.create();
      await new Promise((resolve) => setTimeout(resolve, 500));

      await session.sendKey('printf "line-%s\\n" {0..49}');
      await session.sendKey("Enter");
      let content = "";
      await waitForCondition(async () => {
        content = await history(session);
        return content.includes("line-49");
      });

      // Should see both early and late lines
      expect(content).toContain("line-0");
      expect(content).toContain("line-49");
    });

    test("keeps far more history than the default of tmux", async () => {
      const session = new TmuxSession({
        sessionName: "long-history",
        command: ["sh", "-c", "seq -f 'line %.0f' 1 5000; exec sleep 60"],
        cwd: testDir,
        env: {},
      });
      sessions.push(session);
      await session.create();
      expect(
        await waitForCondition(async () => (await history(session)).includes("line 5000"))
      ).toBe(true);
      expect(await history(session)).toStartWith("line 1\n");
    });

    test("a scroll or search answers with the screen it leads to", async () => {
      const calls = await traceTmux("none");
      const session = new TmuxSession({
        sessionName: "scroll-screen",
        command: ["sh", "-c", "seq -f 'line %.0f' 1 200; exec sleep 60"],
        cwd: testDir,
        env: {},
        rows: 10,
      });
      sessions.push(session);
      await session.create();
      expect(
        await waitForCondition(async () => (await history(session)).includes("line 200"))
      ).toBe(true);

      const top = await session.scrollToEdge("top");
      expect(top.output).toStartWith("line 1\n");
      expect(top.info).toMatchObject({ mode: "scroll", scrollPosition: 191, historySize: 191 });
      const before = (await calls()).length;
      const down = await session.scroll("down", 5);
      // One for the step and its position, one for the screen. A check of the exit can come between.
      expect((await calls()).slice(before).filter((call) => call !== "display-message")).toEqual([
        "send-keys",
        "capture-pane",
      ]);
      expect(down.output).toStartWith("line 6\n");
      expect(down.info.scrollPosition).toBe(186);
      expect(down.output).toBe(await session.captureVisiblePane());

      const found = await session.searchBackward("line 3");
      expect(found.output).toContain("line 3\n");
      expect(found.info.mode).toBe("search");
      const live = await session.scroll("down", 500);
      expect(live.output).toContain("line 200\n");
      expect(live.info).toMatchObject({ mode: "interactive", scrollPosition: 0 });
      expect(live.cursor?.visible).toBe(true);
    });

    for (const mode of ["copy-mode", "choose-tree", "clock-mode"])
      test(`input reaches the program when a person left the terminal in ${mode}`, async () => {
        const session = new TmuxSession({
          sessionName: "modes",
          command: ["cat"],
          cwd: testDir,
          env: {},
        });
        sessions.push(session);
        await session.create();
        const open = async () =>
          expect(await Bun.spawn(["tmux", mode, "-t", "modes"]).exited).toBe(0);
        await open();
        session.write("first");
        await session.flush();
        await open();
        await session.sendKey("Enter");
        const typed = async () => (await session.captureVisiblePane()).trim();
        expect(await waitForCondition(async () => (await typed()) === "first\nfirst")).toBe(true);
        await open();
        await session.pastePrompt("two\nlines");
        await session.sendKey("Enter");
        // The terminal shows it once and cat repeats it.
        expect(
          await waitForCondition(async () => (await typed()).split("lines").length === 3)
        ).toBe(true);

        await session.enterScrollMode();
        await Bun.spawn(["tmux", "send-keys", "-t", "modes", "-X", "cancel"]).exited;
        await session.exitScrollMode();
        expect(session.mode).toBe("interactive");
      }, 20_000);

    test("a pane that a person opens beside the program gets no input and can close", async () => {
      const options = { sessionName: "split", command: ["cat"], cwd: testDir, env: {} };
      const tmux = async (...args: string[]) =>
        (await runTmuxClient(args, 10_000))?.stdout.trim() ?? "";
      const split = () => tmux("split-window", "-t", "=split:", "-P", "-F", "#{pane_id}", "sh");
      const panes = () => tmux("list-panes", "-t", "=split:", "-F", "#{pane_id}");
      const first = new TmuxSession(options);
      sessions.push(first);
      await first.create();
      let other = await split();
      await first.pastePrompt("two\nlines");
      first.detach();

      // A daemon that starts later has no saved pane, and the active one is the other.
      const session = new TmuxSession(options);
      sessions.push(session);
      await session.adopt();
      session.write("typed");
      await session.flush();
      await session.sendKey("Enter");
      expect(await waitForCondition(async () => (await history(session)).includes("typed"))).toBe(
        true
      );
      expect(await history(session)).toContain("two\nlines");
      expect(await tmux("capture-pane", "-p", "-t", other)).not.toMatch(/two|lines|typed/);

      await tmux("send-keys", "-t", other, "exit", "Enter");
      expect(await waitForCondition(async () => session.target.endsWith(`.${await panes()}`))).toBe(
        true
      );
      await Bun.sleep(1500);
      expect(session.closed).toBe(false);
      other = await split();
      await tmux("kill-pane", "-t", session.target);
      expect(await waitForCondition(() => session.closed)).toBe(true);
    }, 30_000);

    test("a pane of a new tmux server is not the one with the same ID before", async () => {
      const start = async (sessionName: string) => {
        const session = new TmuxSession({ sessionName, command: ["cat"], cwd: testDir, env: {} });
        sessions.push(session);
        await session.create();
        return session;
      };
      const lost = await start("lost");
      lost.setLive(false);
      await runTmuxClient(["kill-server"], 10_000);
      const other = await start("other");
      expect(other.target).toBe(lost.target.replace("lost", "other"));

      await expect(lost.pastePrompt("typed")).rejects.toThrow();
      expect((await history(other)).trim()).toBe("");
      lost.checkIdle((await listTmuxPanes())?.get(lost.target));
      expect(await waitForCondition(() => lost.closed)).toBe(true);
      expect(other.closed).toBe(false);
    }, 20_000);

    test("throws error when capturing closed session", async () => {
      const sessionName = `test-capture-closed-${randomUUID().slice(0, 8)}`;
      const session = new TmuxSession({
        sessionName,
        command: ["sleep", "0.1"],
        cwd: testDir,
        env: {},
      });
      sessions.push(session);

      await session.create();
      await session.kill("SIGKILL");
      await new Promise((resolve) => setTimeout(resolve, 200));

      await expect(session.captureVisiblePane()).rejects.toThrow();
    });
  });

  describe("Output Logging", () => {
    test("writes the program's response to the configured log file", async () => {
      const sessionName = `test-log-${randomUUID().slice(0, 8)}`;
      const logPath = path.join(testDir, `${sessionName}.log`);

      const session = new TmuxSession({
        sessionName,
        command: ["sh", "-c", 'read -r line; echo "logged:$line"; read -r end'],
        cwd: testDir,
        env: {},
        outputLogPath: logPath,
        onData: () => {},
      });
      sessions.push(session);

      await session.create();
      await session.sendKey("output-test");
      await session.sendKey("Enter");

      await waitForCondition(async () =>
        (await fs.readFile(logPath, "utf-8")).includes("logged:output-test")
      );
      expect(await fs.readFile(logPath, "utf-8")).toContain("logged:output-test");
    }, 10000);
  });

  describe("Cleanup and Resource Management", () => {
    test("uses healthy captures for exit status and delivers final output before exit", async () => {
      const calls = await traceTmux("none");
      const events: string[] = [];
      let ready = false;
      const session = new TmuxSession({
        sessionName: "stream-status",
        command: ["sh", "-c", "echo ready; read line; echo finished; exit 27"],
        cwd: testDir,
        env: {},
        onData: (data) => {
          if (data.includes("ready")) ready = true;
          if (data.includes("finished") && !events.includes("finished")) events.push("finished");
        },
        onExit: (code) => events.push(`exit ${code}`),
      });
      sessions.push(session);
      await session.create();

      expect(await waitForCondition(() => ready)).toBe(true);
      const first = (await calls()).length;
      // Seven captures span at least one 500 ms watchdog tick, even on a fast machine.
      expect(
        await waitForCondition(
          async () =>
            (await calls()).slice(first).filter((action) => action === "capture-pane").length >= 7
        )
      ).toBe(true);
      expect((await calls()).slice(first)).not.toContain("display-message");

      await session.sendKey("Enter");
      expect(await waitForCondition(() => session.closed)).toBe(true);
      expect(events).toEqual(["finished", "exit 27"]);
    }, 15000);

    test("cleans up all timers on exit", async () => {
      const sessionName = `test-cleanup-${randomUUID().slice(0, 8)}`;
      let exitCalled = false;

      const session = new TmuxSession({
        sessionName,
        command: ["bash", "-c", "sleep 0.5 && exit 0"],
        cwd: testDir,
        env: {},
        onData: () => {},
        onExit: () => {
          exitCalled = true;
        },
      });
      sessions.push(session);

      await session.create();

      // Wait for natural exit
      await waitForCondition(() => session.closed);

      expect(session.closed).toBe(true);
      expect(exitCalled).toBe(true);

      // Verify no pending timers (implicit - process should exit cleanly)
    });

    test("stops output polling when session killed externally", async () => {
      const sessionName = `test-external-kill-${randomUUID().slice(0, 8)}`;
      const exits: number[] = [];
      const session = new TmuxSession({
        sessionName,
        command: ["sleep", "3600"],
        cwd: testDir,
        env: {},
        onData: () => {},
        onExit: (code) => exits.push(code),
      });
      sessions.push(session);
      await session.create();

      const errors = spyOn(console, "error");
      try {
        const proc = Bun.spawn(["tmux", "kill-session", "-t", sessionName]);
        expect(await proc.exited).toBe(0);
        await waitForCondition(() => session.closed);
        expect(session.closed).toBe(true);
        expect(exits).toEqual([1]);
        expect(errors.mock.calls.some(([msg]) => String(msg).includes(sessionName))).toBe(false);
      } finally {
        errors.mockRestore();
      }
    });
  });
});
