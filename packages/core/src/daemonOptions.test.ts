import { describe, expect, test } from "bun:test";
import { parseDaemonStart } from "./daemonOptions";

describe("daemon startup options", () => {
  test("keeps the foreground default, detached dashboard and custom socket", () => {
    expect(parseDaemonStart([], {})).toMatchObject({ web: false, detach: false });
    expect(
      parseDaemonStart(
        ["-s", "a b", "--web", "--port", "4000", "--web-dir", "my dir", "--detach"],
        {}
      )
    ).toEqual({ web: true, port: 4000, webDir: "my dir", socketPath: "a b", detach: true });
    expect(parseDaemonStart(["--socket", "local.sock"], {}).socketPath).toBe("local.sock");
  });

  test("rejects unknown words, misspelled flags, missing values and conflicting choices", () => {
    for (const args of [
      ["statsu"],
      ["--web", "status"],
      ["--detatch"],
      ["--dry-run"],
      ["--"],
      ["--port"],
      ["--port", "--detach"],
      ["--port", "22.5"],
      ["--port", "8000x"],
      ["--port", "65536"],
      ["--port", "8100", "--port", "8000"],
      ["--web-dir"],
      ["--web-dir", "--web"],
      ["--web-dir", "a", "--web-dir", "b"],
      ["--socket", " "],
      ["-s", "--web"],
      ["-s", "a", "--socket", "b"],
    ])
      expect(() => parseDaemonStart(args, {})).toThrow();
  });

  test("checks the selected ports without printing the malformed value", () => {
    const env = { CODEPIPER_HTTP_PORT: "1234private", CODEPIPER_WS_PORT: "0" };
    expect(() => parseDaemonStart(["--web"], env)).toThrow(/^CODEPIPER_HTTP_PORT requires/);
    expect(() => parseDaemonStart([], { CODEPIPER_WS_PORT: "1234private" })).toThrow(
      /^CODEPIPER_WS_PORT requires a port from 0 to 65535\.$/
    );
    expect(parseDaemonStart(["--web", "--port", "0"], env).port).toBe(0);
    expect(parseDaemonStart(["--port", "65535"], {}).port).toBe(65535);
  });
});
