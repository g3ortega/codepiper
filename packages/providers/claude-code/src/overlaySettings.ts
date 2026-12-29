import { chmodSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface OverlaySettingsOptions {
  sessionId: string;
  socketPath: string;
  secret: string;
  outputDir?: string;
}

// Claude Code before 2.1.101 ignores every hook in the file when it does not know one of them.
const events = [
  "SessionStart",
  "UserPromptSubmit",
  "Notification",
  "PermissionRequest",
  "Stop",
  "StopFailure",
  "Interrupt",
  "SubagentStop",
] as const;

/** These only report, so Claude does not wait for them. */
const reports = ["UserPromptSubmit", "SubagentStop"];

interface HookCommand {
  type: "command";
  command: string;
  /** Seconds. Claude goes on without an answer after that, and asks for permission itself. */
  timeout: number;
  async?: boolean;
}

export interface ClaudeCodeSettings {
  hooks: Record<(typeof events)[number], { hooks: HookCommand[] }[]>;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function writePrivateFile(path: string, content: string, mode: number) {
  writeFileSync(path, content, { mode });
  // Creation mode alone leaves old permissions in place when resuming.
  chmodSync(path, mode);
}

export async function generateOverlaySettings(options: OverlaySettingsOptions): Promise<string> {
  const {
    sessionId,
    socketPath,
    secret,
    outputDir = join(tmpdir(), "codepiper", "settings"),
  } = options;
  if (!/^[A-Za-z0-9_-]+$/.test(sessionId))
    throw new Error("Supply a session ID with letters, digits, hyphens or underscores.");
  await mkdir(outputDir, { recursive: true, mode: 0o700 });
  chmodSync(outputDir, 0o700);

  const cliPath = join(import.meta.dir, "../../../cli/src/main.ts");
  const hookScriptPath = join(outputDir, `${sessionId}.hook-forward.sh`);
  // The settings JSON and process arguments must never contain the hook credential.
  writePrivateFile(
    hookScriptPath,
    [
      "#!/bin/sh",
      "set -eu",
      `export CODEPIPER_UNIX_SOCK=${shellQuote(socketPath)}`,
      `export CODEPIPER_SESSION=${shellQuote(sessionId)}`,
      `export CODEPIPER_SECRET=${shellQuote(secret)}`,
      `exec ${shellQuote(process.execPath)} --no-install --no-env-file ${shellQuote(cliPath)} hook-forward`,
      "",
    ].join("\n"),
    0o700
  );

  const command = `sh ${shellQuote(hookScriptPath)}`;
  const forward = (event: string): HookCommand => ({
    type: "command",
    command,
    timeout: 60,
    ...(reports.includes(event) && { async: true }),
  });
  const settings = {
    hooks: Object.fromEntries(events.map((event) => [event, [{ hooks: [forward(event)] }]])),
  };
  const settingsPath = join(outputDir, `${sessionId}.json`);
  writePrivateFile(settingsPath, JSON.stringify(settings, null, 2), 0o600);
  return settingsPath;
}
