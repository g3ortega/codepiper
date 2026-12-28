import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ClaudeCodeSettings, generateOverlaySettings } from "./overlaySettings";

describe("Claude settings overlay", () => {
  let outputDir: string;
  const sessionId = "session-1";
  const secret = "fixture's token";
  beforeEach(async () => {
    outputDir = await mkdtemp(join(tmpdir(), "cp hook's "));
  });
  afterEach(async () => rm(outputDir, { recursive: true, force: true }));

  function write(id = sessionId) {
    return generateOverlaySettings({
      sessionId: id,
      secret,
      socketPath: join(outputDir, "socket"),
      outputDir,
    });
  }

  test("each session gets its own settings and script with one forwarder per event", async () => {
    const path = await write();
    const second = await write("session-2");
    expect(path).not.toBe(second);
    const text = await Bun.file(path).text();
    expect(text).not.toContain(secret);
    const settings: ClaudeCodeSettings = JSON.parse(text);
    expect(Object.keys(settings)).toEqual(["hooks"]);
    expect(Object.keys(settings.hooks).sort()).toEqual([
      "Notification",
      "PermissionRequest",
      "SessionStart",
      "Stop",
    ]);
    const command = settings.hooks.SessionStart[0]?.hooks[0]?.command;
    expect(command).toContain("session-1.hook-forward.sh");
    for (const hooks of Object.values(settings.hooks)) {
      expect(hooks).toEqual([{ hooks: [{ type: "command", command }] }]);
    }
    expect(await Bun.file(second).text()).toContain("session-2.hook-forward.sh");
    expect(await readdir(outputDir)).toHaveLength(4);
  });

  test("restores restrictive permissions on resume", async () => {
    const path = await write();
    const script = join(outputDir, `${sessionId}.hook-forward.sh`);
    await chmod(outputDir, 0o755);
    await chmod(path, 0o644);
    await chmod(script, 0o755);
    await write();
    for (const [file, mode] of [
      [path, 0o600],
      [script, 0o700],
      [outputDir, 0o700],
    ] as const) {
      expect((await stat(file)).mode & 0o777).toBe(mode);
    }
  });

  test("unsupported forwarding and invalid IDs leave the directory untouched", async () => {
    await expect(
      generateOverlaySettings({
        sessionId,
        secret,
        outputDir,
        socketPath: "socket",
        enableStatusline: true,
      })
    ).rejects.toThrow("enableStatusline");
    await expect(write("bad/id")).rejects.toThrow("session ID");
    expect(await readdir(outputDir)).toEqual([]);
  });

  test("the generated command forwards stdin through the CLI using the chosen socket", async () => {
    const path = await write();
    const settings: ClaudeCodeSettings = await Bun.file(path).json();
    const command = settings.hooks.Notification[0]?.hooks[0]?.command;
    if (!command) throw new Error("Missing Notification hook");
    const event = { hook_event_name: "Notification", message: "Ready" };
    const requests: unknown[] = [];
    const server = Bun.serve({
      unix: join(outputDir, "socket"),
      async fetch(req) {
        requests.push([
          req.method,
          new URL(req.url).pathname,
          req.headers.get("X-CodePiper-Secret"),
          await req.json(),
        ]);
        return Response.json({ success: true });
      },
    });
    try {
      const proc = Bun.spawn(["/bin/sh", "-c", command], {
        cwd: outputDir,
        env: { PATH: "/usr/bin:/bin", HOME: outputDir },
        stdin: new Blob([JSON.stringify(event)]),
        stdout: "pipe",
        stderr: "pipe",
        timeout: 5000,
      });
      const { exit, out, err } = await Promise.allKeyed({
        exit: proc.exited,
        out: new Response(proc.stdout).text(),
        err: new Response(proc.stderr).text(),
      });
      expect(exit, err).toBe(0);
      expect(out).toBe("");
      expect(requests).toEqual([
        ["POST", "/hooks/claude", secret, { sessionId, event: "Notification", data: event }],
      ]);
    } finally {
      await server.stop(true);
    }
  }, 10000);
});
