import { getSocketPath, readErrorJson, readJson, responseErrorMessage } from "../lib/api";
import { commandValue } from "../lib/args";
import { colors, success } from "../lib/format";

interface AuthOptions {
  socket: string;
  subcommand: string;
  args: string[];
}

export function parseAuthOptions(args: string[]): AuthOptions {
  let socket = getSocketPath();
  const positional: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) {
      continue;
    }
    if (arg === "--socket" || arg === "-s") {
      socket = commandValue(args, i, arg);
      i++;
    } else if (arg.startsWith("-") && positional[0] !== "reset-password") {
      throw new Error("Unknown option. Check auth --help.");
    } else {
      positional.push(arg);
    }
  }

  return {
    socket,
    subcommand: positional[0] || "status",
    args: positional.slice(1),
  };
}

async function daemonRequest<T>(socket: string, path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`http://localhost${path}`, {
    unix: socket,
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });

  if (!response.ok) {
    const errorData = await readErrorJson(response);
    throw new Error(responseErrorMessage(response, errorData));
  }

  return readJson<T>(response);
}

async function handleStatus(socket: string): Promise<void> {
  const status = await daemonRequest<{ setupRequired: boolean; mfaEnabled: boolean }>(
    socket,
    "/auth/status"
  );

  console.log("Auth Configuration:");
  console.log(
    status.setupRequired
      ? `  Password:  ${colors.yellow}Not set${colors.reset} (setup required)`
      : `  Password:  ${colors.green}Configured${colors.reset}`
  );
  console.log(
    status.mfaEnabled
      ? `  MFA:       ${colors.green}Enabled${colors.reset}`
      : `  MFA:       ${colors.yellow}Disabled${colors.reset}`
  );
}

interface ResetPasswordFlags {
  generate: boolean;
}

export function parseResetPasswordFlags(args: string[]): ResetPasswordFlags {
  const flags: ResetPasswordFlags = { generate: false };
  for (const arg of args) {
    if (arg === "--generate" || arg === "-g") {
      flags.generate = true;
      continue;
    }
    throw new Error(`Unknown reset-password option: ${arg}`);
  }
  return flags;
}

async function handleResetPassword(socket: string, args: string[]): Promise<void> {
  const flags = parseResetPasswordFlags(args);
  if (flags.generate) {
    const result = await daemonRequest<{ ok: boolean; generated: boolean; password: string }>(
      socket,
      "/auth/cli/reset-password",
      {
        method: "POST",
        body: JSON.stringify({ generate: true }),
      }
    );

    success("Password rotated with a generated secure value");
    console.log(`  New password: ${result.password}`);
    console.log("  All existing sessions have been invalidated.");
    console.log("  Keep this password secure and complete MFA onboarding if prompted.");
    return;
  }

  process.stdout.write("New password: ");
  const password = await readPasswordFromStdin();

  if (password.length < 8) {
    console.error("Error: Password must be at least 8 characters");
    process.exit(1);
  }

  process.stdout.write("Confirm password: ");
  const confirm = await readPasswordFromStdin();

  if (password !== confirm) {
    console.error("Error: Passwords do not match");
    process.exit(1);
  }

  await daemonRequest(socket, "/auth/cli/reset-password", {
    method: "POST",
    body: JSON.stringify({ password }),
  });

  success("Password reset successfully");
  console.log("  All existing sessions have been invalidated.");
}

async function confirmed(question: string): Promise<boolean> {
  process.stdout.write(`${question} (yes/no): `);
  if ((await readLineFromStdin()).toLowerCase() === "yes") return true;
  console.log("Cancelled.");
  return false;
}

async function handleResetMfa(socket: string): Promise<void> {
  if (!(await confirmed("Are you sure you want to disable MFA?"))) return;

  await daemonRequest(socket, "/auth/cli/reset-mfa", {
    method: "POST",
  });

  success("MFA has been disabled");
}

async function handleSessions(socket: string): Promise<void> {
  const data = await daemonRequest<{
    sessions: Array<{
      createdAt: string | number;
      lastUsedAt: string | number;
      ipAddress: string | null;
      userAgent: string | null;
    }>;
  }>(socket, "/auth/sessions");
  const sessions = data.sessions;

  if (sessions.length === 0) {
    console.log("No active sessions.");
    return;
  }

  console.log(`Active sessions (${sessions.length}):\n`);

  for (const session of sessions) {
    const created = new Date(session.createdAt).toLocaleString();
    const lastUsed = new Date(session.lastUsedAt).toLocaleString();
    const ip = session.ipAddress || "unknown";
    const ua = parseUserAgent(session.userAgent);

    console.log(`  ${ua}`);
    console.log(`    IP: ${ip}  |  Created: ${created}  |  Last active: ${lastUsed}`);
    console.log();
  }
}

async function handleRevokeAll(socket: string): Promise<void> {
  if (!(await confirmed("Revoke all active sessions?"))) return;

  await daemonRequest(socket, "/auth/sessions/revoke-all", {
    method: "POST",
  });

  success("All sessions have been revoked");
}

function parseUserAgent(ua: string | null): string {
  if (!ua) return "Unknown device";
  if (ua.includes("Firefox")) return "Firefox";
  if (ua.includes("Edg/")) return "Edge";
  if (ua.includes("Chrome")) return "Chrome";
  if (ua.includes("Safari")) return "Safari";
  if (ua.includes("curl")) return "curl";
  return "Browser";
}

function readLineFromStdin(): Promise<string> {
  return new Promise((resolve) => {
    process.stdin.once("readable", () => {
      const chunk: Buffer | null = process.stdin.read();
      resolve(chunk?.toString("utf-8", 0, 1024).trim() ?? "");
    });
  });
}

async function readPasswordFromStdin(): Promise<string> {
  // Disable echo for password input
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
  }

  const chars: string[] = [];

  return new Promise((resolve) => {
    const onData = (data: Buffer) => {
      const char = data.toString("utf-8");

      for (const c of char) {
        if (c === "\r" || c === "\n") {
          // Enter pressed
          if (process.stdin.isTTY) {
            process.stdin.setRawMode(false);
          }
          process.stdin.removeListener("data", onData);
          process.stdout.write("\n");
          resolve(chars.join(""));
          return;
        }
        if (c === "\x03") {
          // Ctrl+C
          if (process.stdin.isTTY) {
            process.stdin.setRawMode(false);
          }
          process.stdout.write("\n");
          process.exit(1);
        }
        if (c === "\x7f" || c === "\b") {
          // Backspace
          if (chars.length > 0) {
            chars.pop();
            process.stdout.write("\b \b");
          }
        } else {
          chars.push(c);
          process.stdout.write("*");
        }
      }
    };

    process.stdin.resume();
    process.stdin.on("data", onData);
  });
}

export async function runAuthCommand(args: string[]): Promise<void> {
  const options = parseAuthOptions(args);

  switch (options.subcommand) {
    case "status":
      await handleStatus(options.socket);
      break;
    case "reset-password":
      await handleResetPassword(options.socket, options.args);
      break;
    case "reset-mfa":
      await handleResetMfa(options.socket);
      break;
    case "sessions":
      await handleSessions(options.socket);
      break;
    case "revoke-all":
      await handleRevokeAll(options.socket);
      break;
    default:
      console.error(`Unknown auth subcommand: ${options.subcommand}`);
      console.error(
        "Available subcommands: status, reset-password [--generate], reset-mfa, sessions, revoke-all"
      );
      process.exit(1);
  }
}
