import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { getPositional, getSocket } from "../lib/args";
import { parseAttachOptions } from "./attach";
import { parseAuthOptions } from "./auth";
import { parseDoctorOptions } from "./doctor";
import { parseKeysOptions } from "./keys";
import { runKillCommand } from "./kill";
import { parseLogsOptions } from "./logs";
import { parseModelOptions } from "./model";
import { parseProvidersOptions } from "./providers";
import { runResizeCommand } from "./resize";
import { parseSendOptions } from "./send";
import { parseSessionsOptions } from "./sessions";
import { parseSlashOptions } from "./slash";
import { parseStartOptions } from "./start";
import { runStopCommand } from "./stop";
import {
  parseWorkflowCancelOptions,
  parseWorkflowCreateOptions,
  parseWorkflowListOptions,
  parseWorkflowLogsOptions,
  parseWorkflowRunOptions,
  parseWorkflowShowOptions,
  parseWorkflowStatusOptions,
} from "./workflow";

const envSocket = "/tmp/codepiper-command-fixture.sock";
const override = "/tmp/explicit socket.sock";
const parsers: [string, (args: string[]) => { socket: string }, string[]][] = [
  ["start", parseStartOptions, ["-p", "codex"]],
  ["sessions", parseSessionsOptions, []],
  ["attach", parseAttachOptions, ["abc", "--follow"]],
  ["slash", parseSlashOptions, ["abc", "status"]],
  ["logs", parseLogsOptions, ["abc"]],
  ["providers", parseProvidersOptions, []],
  ["doctor", parseDoctorOptions, []],
  ["auth", parseAuthOptions, ["status"]],
  ["send", parseSendOptions, ["abc", "--draft", "ok"]],
  ["keys", parseKeysOptions, ["abc", "enter"]],
  ["workflow create", parseWorkflowCreateOptions, ["test.yaml"]],
  ["workflow list", parseWorkflowListOptions, []],
  ["workflow show", parseWorkflowShowOptions, ["abc"]],
  ["workflow run", parseWorkflowRunOptions, ["abc", "-v", "A=1"]],
  ["workflow status", parseWorkflowStatusOptions, ["abc"]],
  ["workflow cancel", parseWorkflowCancelOptions, ["abc"]],
  ["workflow logs", parseWorkflowLogsOptions, ["abc", "--follow"]],
];

describe("selected daemon", () => {
  const previousSocket = process.env.CODEPIPER_SOCKET;
  beforeEach(() => {
    process.env.CODEPIPER_SOCKET = envSocket;
  });
  afterEach(() => {
    if (previousSocket === undefined) delete process.env.CODEPIPER_SOCKET;
    else process.env.CODEPIPER_SOCKET = previousSocket;
  });

  test("an unset daemon uses the standard socket", () => {
    delete process.env.CODEPIPER_SOCKET;
    for (const [, parse, args] of parsers) expect(parse(args).socket).toBe("/tmp/codepiper.sock");
  });

  for (const [name, parse, args] of parsers) {
    test(`${name} prefers an explicit path to the selected daemon`, () => {
      expect(parse(args).socket).toBe(envSocket);
      expect(parse(["-s", override, ...args]).socket).toBe(override);
      expect(parse([...args, "--socket", override]).socket).toBe(override);
      for (const path of ["", "  ", "--follow", "-s", "--"]) {
        expect(() => parse([...args, "--socket", path])).toThrow("--socket requires");
      }
      expect(() => parse([...args, "-s"])).toThrow("-s requires");
      expect(() => parse([...args, "--sockt", override])).toThrow();
    });
  }

  test("shared command helpers skip the socket path when looking up object IDs", () => {
    const args = ["-s", override, "one", "two", "--", "--socket", "payload"];
    expect(getSocket(args)).toBe(override);
    expect(getPositional(args, 0)).toBe("one");
    expect(getPositional(args, 1)).toBe("two");
    expect(getSocket(["show", "--", "-s", "literal"])).toBe(envSocket);
    expect(() => getSocket(["abc", "--socket"])).toThrow("requires a value");
    expect(() => getSocket(["abc", "--socket", "--follow"])).toThrow("requires a value");
  });

  test("model prefers the explicit socket, then the selected daemon, then the legacy setting", () => {
    const previous = process.env.CODEPIPER_UNIX_SOCK;
    try {
      process.env.CODEPIPER_UNIX_SOCK = "/legacy.sock";
      expect(parseModelOptions(["abc"]).socketPath).toBe(envSocket);
      expect(parseModelOptions(["-s", override, "abc", "sonnet"])).toEqual({
        sessionId: "abc",
        socketPath: override,
        model: "sonnet",
        action: "set",
      });
      expect(parseModelOptions(["abc", "--socket", override]).socketPath).toBe(override);
      expect(() => parseModelOptions(["abc", "-s"])).toThrow("requires a value");
      delete process.env.CODEPIPER_SOCKET;
      expect(parseModelOptions(["abc"]).socketPath).toBe("/legacy.sock");
    } finally {
      if (previous === undefined) delete process.env.CODEPIPER_UNIX_SOCK;
      else process.env.CODEPIPER_UNIX_SOCK = previous;
    }
  });

  test("an option after a missing value cannot change the selected daemon", () => {
    expect(() => parseLogsOptions(["abc", "--since", "--socket", override])).toThrow("--since");
    expect(() => parseSessionsOptions(["-p", "-s", override])).toThrow("-p");
    expect(parseLogsOptions(["abc", "--since", "-1", "-s", override])).toMatchObject({
      socket: override,
      since: "-1",
    });
  });

  test("a provider or slash payload can contain literal socket options", () => {
    const payload = ["--socket", "literal", "-s", "--", "-1"];
    expect(parseStartOptions(["-p", "codex", "--", ...payload])).toMatchObject({
      socket: envSocket,
      additionalArgs: payload,
    });
    expect(parseAttachOptions(["abc", "--", ...payload]).socket).toBe(envSocket);
    expect(parseLogsOptions(["abc", "--", ...payload]).socket).toBe(envSocket);
    expect(parseSlashOptions(["abc", "-s", override, "explain", "--", ...payload])).toEqual({
      sessionId: "abc",
      command: "explain",
      socket: override,
      args: payload,
    });
  });

  test("stop, kill and resize separate the session ID and dimensions from socket values", async () => {
    using request = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ ok: true }));
    using _output = spyOn(console, "log").mockImplementation(() => {});
    await runStopCommand(["-s", override, "abc"]);
    await runKillCommand(["--socket", override, "abc"]);
    await runResizeCommand(["abc", "120", "-s", override, "40"]);
    await runStopCommand(["abc"]);
    const requests = request.mock.calls.map(([url, init]) => [
      url,
      init && "unix" in init ? init.unix : undefined,
      init?.body && JSON.parse(String(init.body)),
    ]);
    expect(requests).toEqual([
      ["http://localhost/sessions/abc/stop", override, undefined],
      ["http://localhost/sessions/abc/kill", override, undefined],
      ["http://localhost/sessions/abc/resize", override, { cols: 120, rows: 40 }],
      ["http://localhost/sessions/abc/stop", envSocket, undefined],
    ]);
  });

  test("incomplete or ambiguous mutations never reach either daemon", async () => {
    using request = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ ok: true }));
    for (const run of [runStopCommand, runKillCommand]) {
      for (const args of [
        ["abc", "-s"],
        ["-s", override],
        ["abc", "--sockt", override],
        ["abc", "other"],
      ]) {
        await expect(run(args)).rejects.toThrow();
      }
    }
    await expect(runResizeCommand(["-s", override, "abc", "95"])).rejects.toThrow();
    await expect(runResizeCommand(["abc", "95", "30", "--socket", " "])).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
});
