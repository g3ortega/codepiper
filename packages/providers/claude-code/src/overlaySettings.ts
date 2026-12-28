import { chmodSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface OverlaySettingsOptions {
  sessionId: string;
  socketPath: string;
  secret: string;
  outputDir?: string;
  /** Explicit true is rejected because CodePiper has no status line receiver. */
  enableStatusline?: boolean;
}

type Event = "SessionStart" | "Notification" | "PermissionRequest" | "Stop";

export interface ClaudeCodeSettings {
  hooks: Record<Event, { hooks: { type: "command"; command: string }[] }[]>;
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
  if (options.enableStatusline) {
    throw new Error(
      "CodePiper does not support Claude status line forwarding. Remove enableStatusline or set it to false."
    );
  }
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

  const forward = [
    { hooks: [{ type: "command" as const, command: `sh ${shellQuote(hookScriptPath)}` }] },
  ];
  const settings: ClaudeCodeSettings = {
    hooks: {
      SessionStart: forward,
      Notification: forward,
      PermissionRequest: forward,
      Stop: forward,
    },
  };
  const settingsPath = join(outputDir, `${sessionId}.json`);
  writePrivateFile(settingsPath, JSON.stringify(settings, null, 2), 0o600);
  return settingsPath;
}
