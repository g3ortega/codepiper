import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { spawn } from "bun";

import { version } from "../../../package.json";

const CLI_PATH = path.join(import.meta.dir, "main.ts");

async function runCLI(
  args: string[],
  env = process.env
): Promise<{
  stdout: string;
  stderr: string;
  exitCode: number;
}> {
  const proc = spawn(["bun", "run", CLI_PATH, ...args], {
    env,
    stdout: "pipe",
    stderr: "pipe",
  });

  await proc.exited;
  const exitCode = (await proc.exitCode) || 0;

  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();

  return { stdout, stderr, exitCode };
}

describe("CLI entry point", () => {
  test("prints the packaged version without a daemon", async () => {
    for (const flag of ["--version", "-v"]) {
      const result = await runCLI([flag]);
      expect(result.exitCode).toBe(0);
      expect(result.stdout.trim()).toBe(version);
    }
  });

  test("shows help when no arguments provided", async () => {
    const { stdout, exitCode } = await runCLI([]);

    expect(stdout).toContain("Usage: codepiper <command>");
    expect(stdout).toContain("Commands:");
    expect(exitCode).toBe(0);
  });

  test("shows help with --help flag", async () => {
    const { stdout, exitCode } = await runCLI(["--help"]);

    expect(stdout).toContain("Usage: codepiper <command>");
    expect(exitCode).toBe(0);
  });

  test("shows help with -h flag", async () => {
    const { stdout, exitCode } = await runCLI(["-h"]);

    expect(stdout).toContain("Usage: codepiper <command>");
    expect(exitCode).toBe(0);
  });

  test("shows command help", async () => {
    const { stdout, exitCode } = await runCLI(["start", "--help"]);

    expect(stdout).toContain("Usage: codepiper start");
    expect(stdout).toContain("--provider");
    expect(stdout).toContain("codepiper start -p opencode");
    expect(stdout).toContain("--standalone");
    expect(stdout).toContain("--launch-id <uuid-v4>");
    expect(stdout).toContain("only while they retain the record");
    expect(exitCode).toBe(0);
    const lookup = await runCLI(["sessions", "--help"]);
    expect(lookup.exitCode).toBe(0);
    expect(lookup.stdout).toContain("sessions --launch-id <uuid-v4> --json");
    expect(lookup.stdout).toContain("without starting a terminal");
  });

  test("group help exits before dispatch, including daemon stop and a lookup with options", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "codepiper-help-"));
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      CODEPIPER_SOCKET: path.join(home, "unused.sock"),
    };
    try {
      for (const [group, action, ...args] of [
        ["parallel", "list", "--help"],
        ["parallel", "start", "-p", "codex", "-h"],
        ["daemon", "stop", "--help"],
        ["workflow", "run", "--help"],
      ] as const) {
        const result = await runCLI([group, action, ...args], env);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toContain(`Usage: codepiper ${group}`);
        expect(result.stderr).toBe("");
        if (group === "parallel") expect(result.stdout).toContain("list --launch-id");
      }
      const literal = await runCLI(["parallel", "list", "--", "--help"], env);
      expect(literal.exitCode).toBe(1);
      expect(literal.stderr).toContain("Unexpected argument");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("send distinguishes help, rejected input, and a literal draft without submitting", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "cp-send-"));
    const socket = path.join(home, "test.sock");
    const env = { ...process.env, HOME: home, CODEPIPER_SOCKET: socket };
    const received: object[] = [];
    const server = Bun.serve({
      unix: socket,
      async fetch(request) {
        if (request.method === "GET")
          return Response.json({ sessions: [{ id: "demo", cwd: "/work" }] });
        received.push({ path: new URL(request.url).pathname, body: await request.json() });
        return Response.json({ success: true });
      },
    });
    try {
      const help = await runCLI(["send", "demo", "--help"], env);
      expect(help.exitCode).toBe(0);
      expect(help.stdout).toContain("send abc123de --draft --");
      const invalid = await runCLI(["send", "demo", "private words", "--no-newlien"], env);
      expect(invalid.exitCode).toBe(1);
      expect(invalid.stderr).toContain("Unknown option");
      expect(invalid.stderr + invalid.stdout).not.toContain("private words");
      expect(received).toEqual([]);
      const draft = await runCLI(
        ["send", "demo", "--draft", "--", "- revisar café", "--help", "--socket", "literal"],
        env
      );
      expect(draft.exitCode).toBe(0);
      expect(draft.stdout).toContain("without pressing Enter");
      expect(draft.stdout).not.toContain("revisar café");
      expect(received).toEqual([
        {
          path: "/sessions/demo/send",
          body: { text: "- revisar café --help --socket literal", newline: false },
        },
      ]);
    } finally {
      await server.stop(true);
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("unknown daemon requests fail before starting a child or creating a data directory", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "codepiper-args-"));
    try {
      for (const args of [
        ["statsu"],
        ["--dry-run"],
        ["start", "--web", "--poort", "9000"],
        ["start", "--port", "3000private"],
        ["--web-dir", "--detach"],
        ["status", "start"],
        ["status", "--web"],
      ]) {
        const result = await runCLI(["daemon", ...args], {
          PATH: process.env.PATH,
          HOME: home,
          CODEPIPER_SOCKET: path.join(home, "unused.sock"),
          TMUX_TMPDIR: home,
        });
        expect(result.exitCode).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).not.toContain("3000private");
        expect(result.stderr).toMatch(/daemon|requires|Unknown option/);
        expect(existsSync(path.join(home, ".codepiper"))).toBe(false);
        expect(existsSync(path.join(home, "unused.sock"))).toBe(false);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("daemon stop rejects a socket selector before inspecting the PID file", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "cp-stop-"));
    try {
      const result = await runCLI(["daemon", "stop", "-s", path.join(home, "unused.sock")], {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
      });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("daemon stop takes no options");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("shows error for unknown command", async () => {
    const { stderr, exitCode } = await runCLI(["unknown"]);

    expect(stderr).toContain("Unknown command 'unknown'");
    expect(exitCode).toBe(1);
  });

  test("shows error when daemon not running", async () => {
    const { stderr, exitCode } = await runCLI([
      "start",
      "--provider",
      "claude-code",
      "--socket",
      "/tmp/nonexistent-codepiper-test.sock",
    ]);

    // Bun may throw different errors for socket connection failures
    expect(
      stderr.includes("Failed to connect to daemon") ||
        stderr.includes("Was there a typo in the url or port?") ||
        stderr.includes("ENOENT")
    ).toBe(true);
    expect(exitCode).toBe(1);
  });
});
