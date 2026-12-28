import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import type { ProviderEvent, StartSessionOptions } from "@codepiper/core";
import { ClaudeCodeProvider } from "./provider";

type SpawnOptions = {
  cwd: string;
  env: Record<string, string>;
  terminal: {
    data(terminal: unknown, bytes: Uint8Array): void;
    exit(terminal: unknown, status: number, signal: string | null): void;
  };
};

function terminal() {
  const write = mock((_data: string) => {});
  const close = mock(() => {});
  const kill = mock(() => {});
  const spawn = mock((_argv: string[], _options: SpawnOptions) => ({
    pid: 12345,
    terminal: { write, close, closed: false },
    kill,
    exited: Promise.resolve(0),
  }));
  return { write, close, kill, spawn };
}

describe("ClaudeCodeProvider", () => {
  const originalSpawn = Bun.spawn;
  const id = "fixture";
  let provider: ClaudeCodeProvider;
  let pty: ReturnType<typeof terminal>;

  beforeEach(() => {
    provider = new ClaudeCodeProvider();
    pty = terminal();
    Bun.spawn = pty.spawn as unknown as typeof Bun.spawn;
  });
  afterEach(async () => {
    Bun.spawn = originalSpawn;
    for (const sessionId of provider.getSessions()) await provider.stopSession(sessionId);
  });

  function start(fields: Partial<StartSessionOptions> = {}) {
    return provider.startSession({ id, cwd: "/fixture", env: { PATH: "/bin" }, ...fields });
  }
  function launched() {
    const call = pty.spawn.mock.calls[0];
    if (!call) throw new Error("Expected a PTY launch");
    return { argv: call[0], options: call[1] };
  }

  for (const billingMode of [undefined, "subscription", "api"] as const) {
    test(`${billingMode ?? "default"} billing preserves unrelated values and leaves the caller's environment alone`, async () => {
      const env = { PATH: "/fixture", ANTHROPIC_API_KEY: "fixture-value" };
      await start({ env, ...(billingMode && { billingMode }) });
      expect(launched().options.env).toEqual(billingMode === "api" ? env : { PATH: "/fixture" });
      expect(env.ANTHROPIC_API_KEY).toBe("fixture-value");
    });
  }

  test("launches the overlay and model arguments without exposing the hook secret", async () => {
    const launch = { model: "sonnet", effort: "high" };
    const handle = await start({ ...launch, args: ["--verbose"] });
    const { argv, options } = launched();
    const path = argv[4];
    if (!path) throw new Error("Missing settings path");
    expect(path).toEndWith(`/${id}.json`);
    expect(existsSync(path)).toBe(true);
    expect(argv).toEqual([
      "claude",
      "--session-id",
      id,
      "--settings",
      path,
      "--model",
      "sonnet",
      "--effort",
      "high",
      "--verbose",
    ]);
    expect(options.cwd).toBe("/fixture");
    expect(handle).toMatchObject({
      id,
      provider: "claude-code",
      cwd: options.cwd,
      pid: 12345,
      status: "STARTING",
      createdAt: expect.any(Date),
      updatedAt: expect.any(Date),
    });
    expect(handle.metadata).toEqual({ settingsPath: path, launch });
    expect(provider.getSessions()).toEqual([id]);
  });

  test("invalid or competing launch settings never reach the PTY", async () => {
    await expect(start({ model: "--verbose" })).rejects.toThrow("model ID");
    await expect(start({ model: "sonnet", args: ["--model", "opus"] })).rejects.toThrow(
      "arguments"
    );
    provider = new ClaudeCodeProvider({ enableStatusline: true });
    await expect(start()).rejects.toThrow("enableStatusline");
    expect(pty.spawn).not.toHaveBeenCalled();
  });

  test("only one concurrent start can own an ID", async () => {
    const launch = start();
    await expect(start()).rejects.toThrow("already started");
    await launch;
    await expect(start()).rejects.toThrow("already started");
    expect(pty.spawn).toHaveBeenCalledTimes(1);
  });

  test("a failed spawn releases its overlay and its ID", async () => {
    pty.spawn.mockImplementationOnce(() => {
      throw new Error("fixture failure");
    });
    await expect(start()).rejects.toThrow("fixture failure");
    const path = launched().argv[4];
    if (!path) throw new Error("Missing settings path");
    expect(existsSync(dirname(path))).toBe(false);
    expect(provider.getSessions()).toEqual([]);
    await start();
  });

  test("text stays literal and named keys use terminal sequences", async () => {
    await start();
    await provider.sendText(id, "draft");
    await provider.sendKeys(id, [
      "enter",
      "Ctrl+C",
      "tab",
      "up",
      "down",
      "left",
      "right",
      "F5",
      "ctrl+z",
      "constructor",
      "x",
    ]);
    expect(pty.write.mock.calls.flat()).toEqual([
      "draft",
      "\r",
      "\x03",
      "\t",
      "\x1b[A",
      "\x1b[B",
      "\x1b[D",
      "\x1b[C",
      "\x1b[15~",
      "\x1a",
      "constructor",
      "x",
    ]);
  });

  test("an exit signal caused by stop counts as an intentional stop", async () => {
    const handle = await start();
    const { terminal } = launched().options;
    pty.kill.mockImplementationOnce(() => terminal.exit(null, 143, "SIGTERM"));
    await provider.stopSession(id);
    expect(handle.status).toBe("STOPPED");
  });

  test("stopping closes the terminal, removes its files and rejects further input", async () => {
    const handle = await start();
    const path = launched().argv[4];
    if (!path) throw new Error("Missing settings path");
    await provider.stopSession(id);
    expect(pty.close).toHaveBeenCalledTimes(1);
    expect(pty.kill).toHaveBeenCalledTimes(1);
    expect(handle.status).toBe("STOPPED");
    expect(existsSync(dirname(path))).toBe(false);
    expect(provider.getSessions()).toEqual([]);
    await expect(provider.sendText(id, "x")).rejects.toThrow("not found");
    await expect(provider.sendKeys(id, ["enter"])).rejects.toThrow("not found");
    await expect(provider.stopSession(id)).rejects.toThrow("not found");
  });

  for (const code of [0, 1]) {
    test(`publishes output and removes the session on exit ${code}`, async () => {
      const events: ProviderEvent[] = [];
      provider.onEvent((event) => events.push(event));
      const handle = await start();
      const { argv, options } = launched();
      options.terminal.data(null, new TextEncoder().encode("hello"));
      options.terminal.exit(null, code, null);
      expect(events).toMatchObject([
        { type: "pty_output", sessionId: id, payload: { data: "hello" } },
        { type: "pty_exit", sessionId: id, payload: { exitCode: code, signal: null } },
      ]);
      expect(handle.status).toBe(code === 0 ? "STOPPED" : "CRASHED");
      expect(provider.getSessions()).toEqual([]);
      if (!argv[4]) throw new Error("Missing settings path");
      expect(existsSync(dirname(argv[4]))).toBe(false);
    });
  }
});
