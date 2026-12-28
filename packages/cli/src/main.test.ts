import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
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
