import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TmuxSession } from "./tmuxSession";
import { TmuxUnavailableError } from "./tmuxSessionProbe";

type Reply = { code?: number; out?: string; error?: string; signalCode?: string } | Error;

async function eventually(check: () => boolean) {
  const end = performance.now() + 3000;
  while (!check() && performance.now() < end) await Bun.sleep(20);
  expect(check()).toBe(true);
}

const input = (keys: string, pane = "=fixture:.%1") =>
  `if-shell -F -t ${pane} #{==:#{pane_mode},copy-mode} send-keys -t '${pane}' -X cancel if-shell -F -t '${pane}' '#{pane_in_mode}' "copy-mode -q -t '${pane}'" ; send-keys -t ${pane} ${keys}`;

describe("tmux stop confirmation", () => {
  let replies: Record<string, Reply>;
  let calls: string[];
  let exits: [number, string | null][];
  let output: string[];
  let session: TmuxSession;
  let restore: () => void;

  beforeEach(() => {
    calls = [];
    exits = [];
    output = [];
    replies = {
      "has-session": {},
      "set-option": {},
      "list-panes": { out: "%1 1\n" },
      "capture-pane": { out: "before\n" },
      "display-message": { out: "%1:0:\n" },
      "send-keys": {},
      "if-shell": {},
      "kill-session": { code: 1 },
    };
    const fakeTmux = new Proxy(Bun.spawn, {
      apply(target, receiver, args) {
        const command = args[0];
        if (command[0] !== "tmux") return Reflect.apply(target, receiver, args);
        calls.push(command.slice(1).join(" "));
        const reply = replies[command[1]];
        if (!reply) throw new Error("Unexpected tmux command");
        if (reply instanceof Error) throw reply;
        return {
          exited: Promise.resolve(reply.code ?? 0),
          signalCode: reply.signalCode ?? null,
          stdout: new Response(reply.out ?? "").body,
          stderr: new Response(reply.error ?? "").body,
        };
      },
    });
    const spy = spyOn(Bun, "spawn").mockImplementation(fakeTmux);
    restore = () => spy.mockRestore();
    session = new TmuxSession({
      sessionName: "fixture",
      cwd: "/fixture",
      command: [],
      env: {},
      onData: (data) => output.push(data),
      onExit: (code, signal) => exits.push([code, signal]),
    });
  });

  afterEach(() => {
    if (!session.closed) session.detach();
    restore();
  });

  test("the window of the command is created after its history limit is set", async () => {
    replies["new-session"] = { out: "3\n" };
    replies["set-option"] = { out: "%1 2000\n" };
    replies["respawn-pane"] = {};
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    await session.create();
    expect(warned.mock.calls).toEqual([["tmux keeps only 2000 lines of history for fixture."]]);
    warned.mockRestore();
    const placeholder = "-c /fixture env -i PATH=/bin:/usr/bin sleep 30";
    expect(calls.slice(0, 2)).toEqual([
      `new-session -d -P -F #{window_index} -s fixture -x 120 -y 30 ${placeholder}`,
      [
        "set-option -t =fixture: history-limit 50000",
        `new-window -k -t =fixture:3 ${placeholder}`,
        "set-option -p -t =fixture: remain-on-exit on",
        "display-message -p -t =fixture: #{pane_id} #{history_limit}",
      ].join(" ; "),
    ]);
    expect(calls[2]).toStartWith("respawn-pane -k -t =fixture: -c /fixture env -i ");
  });

  test("saves a busy screen once a second and its last state when the reading ends", async () => {
    const dir = mkdtempSync(join(tmpdir(), "codepiper-screen-"));
    const outputLogPath = join(dir, "output.log");
    const saved = new Set<string>();
    session = new TmuxSession({
      sessionName: "fixture",
      cwd: "/fixture",
      command: [],
      env: {},
      onData: (data) => output.push(data),
      outputLogPath,
    });
    try {
      await session.adopt();
      const end = performance.now() + 1500;
      while (performance.now() < end) {
        replies["capture-pane"] = { out: `${performance.now()}\n` };
        saved.add(readFileSync(outputLogPath, "utf8"));
        await Bun.sleep(10);
      }
      expect(output.length).toBeGreaterThan(5);
      expect(saved.size).toBeWithin(2, 4);
      const last = output.at(-1);
      session.detach();
      expect(readFileSync(outputLogPath, "utf8")).toBe(`${last}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a refused stop leaves polling and input usable, and concurrent requests share the result", async () => {
    await session.adopt();
    calls.length = 0;
    session.write("queued");
    const stop = session.kill("SIGTERM");
    const concurrent = session.kill("SIGKILL");
    const closedDuringStop = session.closed;
    let lateInputError: unknown;
    try {
      session.write("late");
    } catch (error) {
      lateInputError = error;
    }
    const results = await Promise.allSettled([stop, concurrent]);
    expect(closedDuringStop).toBe(false);
    expect(lateInputError).toBeInstanceOf(TmuxUnavailableError);
    for (const result of results) {
      expect(result.status).toBe("rejected");
      if (result.status === "rejected") expect(result.reason).toBeInstanceOf(TmuxUnavailableError);
    }
    const commands = calls.filter(
      (cmd) => !(cmd.startsWith("display-message") || cmd.startsWith("capture-pane"))
    );
    expect(commands).toEqual([
      input("-l -- queued"),
      input("-- C-c"),
      "kill-session -t =fixture",
      "has-session -t =fixture",
    ]);
    expect(exits).toEqual([]);
    expect(session.closed).toBe(false);

    replies["capture-pane"] = { out: "after\n" };
    session.write("retry");
    await session.sendKey("Enter");
    expect(calls).toContain(input("-l -- retry"));
    expect(calls).toContain(input("-- Enter"));
    await eventually(() => output.includes("after\n"));

    replies["kill-session"] = {};
    await session.kill("SIGKILL");
    await session.kill("SIGKILL");
    expect(session.closed).toBe(true);
    expect(exits).toEqual([[137, "SIGKILL"]]);
    expect(calls.filter((cmd) => cmd.startsWith("kill-session"))).toHaveLength(2);
    expect(calls.filter((cmd) => cmd.startsWith("has-session"))).toHaveLength(1);
  });

  test("an unavailable client and an inconclusive probe do not notify exit", async () => {
    replies["kill-session"] = new Error("client unavailable");
    replies["has-session"] = { code: 1, error: "Permission denied" };
    await expect(session.kill("SIGKILL")).rejects.toThrow(TmuxUnavailableError);
    expect(session.closed).toBe(false);
    expect(exits).toEqual([]);
    expect(calls).toEqual(["kill-session -t =fixture", "has-session -t =fixture"]);

    replies["kill-session"] = { signalCode: "SIGKILL" };
    replies["has-session"] = { code: 1, error: "can't find session: fixture" };
    await session.kill("SIGKILL");
    expect(session.closed).toBe(true);
    expect(exits).toEqual([[137, "SIGKILL"]]);
    expect(calls.at(-1)).toBe("has-session -t =fixture");
  });

  test("a lost reply after a graceful exit succeeds only after confirming absence", async () => {
    replies["if-shell"] = new Error("terminal already gone");
    replies["has-session"] = { code: 1, error: "no server running on /fixture/socket" };
    await session.kill("SIGTERM");
    expect(calls).toEqual([
      input("-- C-c", "=fixture:"),
      "kill-session -t =fixture",
      "has-session -t =fixture",
    ]);
    expect(exits).toEqual([[0, "SIGTERM"]]);
    expect(session.closed).toBe(true);
  });

  test("the watchdog still delivers the natural exit after an unconfirmed kill", async () => {
    await session.adopt();
    replies["has-session"] = new Error("client unavailable");
    await expect(session.kill("SIGKILL")).rejects.toThrow(TmuxUnavailableError);
    expect(exits).toEqual([]);
    replies["display-message"] = { out: "%1:1:23\n" };
    replies["kill-session"] = {};
    await eventually(() => session.closed);
    await session.kill("SIGKILL");
    expect(exits).toEqual([[23, null]]);
    expect(calls.filter((cmd) => cmd.startsWith("kill-session"))).toHaveLength(2);
  });
});
