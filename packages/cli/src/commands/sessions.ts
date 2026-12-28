import type { ProviderId, SessionHandle, SessionStatus } from "@codepiper/core";
import { isLaunchId, type SessionLaunch } from "@codepiper/core/src/sessionLaunch";
import { daemonFetch, readErrorJson, readJson, responseErrorMessage } from "../lib/api";
import { getRequiredValue } from "../lib/args";

export interface SessionsOptions {
  socket: string;
  format: "table" | "json";
  provider?: ProviderId;
  status?: SessionStatus;
  launchId?: string;
}

const VALID_FORMATS = ["table", "json"];

export function parseSessionsOptions(args: string[]): SessionsOptions {
  let socket = "/tmp/codepiper.sock";
  let format: "table" | "json" | undefined;
  let launchId: string | undefined;
  let json = false;
  const lookup = args.some((arg) => arg === "--launch-id" || arg.startsWith("--launch-id="));
  let provider: ProviderId | undefined;
  let status: SessionStatus | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) {
      continue;
    }

    if (arg === "--launch-id" || arg.startsWith("--launch-id=")) {
      if (launchId !== undefined) throw new Error("Supply --launch-id only once.");
      const value = arg === "--launch-id" ? args[++i] : arg.slice("--launch-id=".length);
      if (!isLaunchId(value)) throw new Error("Supply a lowercase UUID v4 for --launch-id.");
      launchId = value;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--socket" || arg === "-s") {
      socket = getRequiredValue(args, i, arg);
      if (lookup && (!socket.trim() || socket.startsWith("-")))
        throw new Error("--socket requires a path.");
      i++;
    } else if (arg === "--format" || arg === "-f") {
      const formatValue = getRequiredValue(args, i, arg);
      i++;
      if (!VALID_FORMATS.includes(formatValue))
        throw new Error("Invalid format. Choose table or json.");
      format = formatValue as "table" | "json";
    } else if (arg === "--provider" || arg === "-p") {
      provider = getRequiredValue(args, i, arg) as ProviderId;
      i++;
    } else if (arg === "--status") {
      status = getRequiredValue(args, i, arg) as SessionStatus;
      i++;
    } else if (lookup) {
      throw new Error("Only --socket and output options can be used with --launch-id.");
    }
  }
  if (lookup && (!launchId || provider !== undefined || status !== undefined))
    throw new Error("Use --launch-id without provider or status filters.");
  if (json && format === "table") throw new Error("Choose --json or --format table.");
  const options: SessionsOptions = {
    socket,
    format: json ? "json" : (format ?? "table"),
  };
  if (launchId) options.launchId = launchId;
  if (provider !== undefined) {
    options.provider = provider;
  }
  if (status !== undefined) {
    options.status = status;
  }

  return options;
}

export async function listSessions(options: SessionsOptions): Promise<SessionHandle[]> {
  const params = new URLSearchParams();
  if (options.provider) {
    params.append("provider", options.provider);
  }
  if (options.status) {
    params.append("status", options.status);
  }

  const queryString = params.toString();
  const url = `http://localhost/sessions${queryString ? `?${queryString}` : ""}`;

  try {
    const response = await fetch(url, {
      unix: options.socket,
      method: "GET",
    });

    if (!response.ok) {
      const errorData = await readErrorJson(response);
      throw new Error(responseErrorMessage(response, errorData));
    }

    const data = await readJson<{ sessions?: any[] }>(response);
    const sessions = data.sessions || [];

    return sessions.map((s: any) => ({
      id: s.id,
      provider: s.provider,
      cwd: s.cwd,
      status: s.status,
      createdAt: new Date(s.createdAt),
      updatedAt: new Date(s.updatedAt),
      pid: s.pid,
      transcriptPath: s.transcriptPath,
      metadata: s.metadata,
    }));
  } catch (error: any) {
    if (error.code === "ENOENT" || error.message?.includes("ENOENT")) {
      throw new Error(`Failed to connect to daemon at ${options.socket}. Is the daemon running?`);
    }
    throw error;
  }
}

// ANSI color codes
const colors = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  // Status colors
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  blue: "\x1b[34m",
  cyan: "\x1b[36m",
  gray: "\x1b[90m",
};

function getStatusColor(status: SessionStatus): string {
  switch (status) {
    case "RUNNING":
      return colors.green;
    case "STARTING":
      return colors.yellow;
    case "STOPPED":
      return colors.gray;
    case "CRASHED":
      return colors.red;
    case "NEEDS_PERMISSION":
      return colors.blue;
    case "NEEDS_INPUT":
      return colors.cyan;
    default:
      return colors.reset;
  }
}

function formatTable(sessions: SessionHandle[]): void {
  if (sessions.length === 0) {
    console.log(`${colors.dim}No sessions found.${colors.reset}`);
    return;
  }

  // Calculate column widths
  const idWidth = Math.max(8, ...sessions.map((s) => s.id.slice(0, 8).length));
  const providerWidth = Math.max(12, ...sessions.map((s) => s.provider.length));
  const statusWidth = Math.max(8, ...sessions.map((s) => s.status.length));

  // Print header with bold
  console.log(
    `${colors.bold}${"ID".padEnd(idWidth)}  ${"PROVIDER".padEnd(providerWidth)}  ${"STATUS".padEnd(statusWidth)}  ${"DIRECTORY".padEnd(35)}  ${"CREATED"}${colors.reset}`
  );
  console.log(
    colors.dim +
      "─".repeat(idWidth + 2 + providerWidth + 2 + statusWidth + 2 + 35 + 2 + 25) +
      colors.reset
  );

  // Print rows with colored status
  for (const session of sessions) {
    const shortId = session.id.slice(0, 8);
    const cwd = session.cwd.length > 35 ? `...${session.cwd.slice(-32)}` : session.cwd;
    const created = session.createdAt.toLocaleString();
    const statusColor = getStatusColor(session.status);

    console.log(
      `${colors.cyan}${shortId.padEnd(idWidth)}${colors.reset}  ${session.provider.padEnd(providerWidth)}  ${statusColor}${session.status.padEnd(statusWidth)}${colors.reset}  ${colors.dim}${cwd.padEnd(35)}${colors.reset}  ${colors.dim}${created}${colors.reset}`
    );
  }

  // Summary with counts by status
  const statusCounts = sessions.reduce(
    (acc, s) => {
      acc[s.status] = (acc[s.status] || 0) + 1;
      return acc;
    },
    {} as Record<string, number>
  );

  const statusSummary = Object.entries(statusCounts)
    .map(([status, count]) => {
      const color = getStatusColor(status as SessionStatus);
      return `${color}${count} ${status.toLowerCase()}${colors.reset}`;
    })
    .join(", ");

  console.log(
    `\n${colors.bold}Total:${colors.reset} ${sessions.length} session(s) (${statusSummary})`
  );
}

async function lookupLaunch(launchId: string, socket: string): Promise<SessionLaunch> {
  const response = await daemonFetch(`/session-launches/${launchId}`, {
    socket,
    method: "GET",
    redirect: "error",
    acceptedStatus: 404,
  }).catch(() => {
    throw new Error(
      "Could not check the launch. Verify the daemon connection and repeat the lookup."
    );
  });
  if (response.status === 404) {
    throw new Error(
      "No launch record found. It may be too early, the record may have expired, or this daemon may not support lookup. Check codepiper sessions and local terminals before starting again."
    );
  }
  const data = await readJson<{ launch: SessionLaunch }>(response).catch(() => null);
  const launch = data?.launch;
  if (launch?.launchId === launchId) {
    const { state } = launch;
    if (state === "registered" && isLaunchId(launch.sessionId)) {
      return { launchId, state, sessionId: launch.sessionId };
    }
    if (state === "starting" || state === "failed" || state === "interrupted") {
      return { launchId, state };
    }
  }
  throw new Error(
    "Could not verify the launch record. Check existing terminals before starting again."
  );
}

function formatLaunch(launch: SessionLaunch) {
  const next = {
    starting: "Wait a moment, then check this launch again.",
    registered: "Check codepiper sessions for the current terminal status.",
    failed: "Check for a leftover worktree before starting again.",
    interrupted: "Inspect existing terminals and worktrees before starting again.",
  };
  console.log(
    `${launch.launchId}  ${launch.state}${launch.state === "registered" ? `  ${launch.sessionId}` : ""}`
  );
  console.log(next[launch.state]);
}

export async function runSessionsCommand(args: string[]): Promise<void> {
  const options = parseSessionsOptions(args);
  if (options.launchId) {
    const launch = await lookupLaunch(options.launchId, options.socket);
    if (options.format === "json") console.log(JSON.stringify({ launch }, null, 2));
    else formatLaunch(launch);
    return;
  }
  const sessions = await listSessions(options);

  if (options.format === "json") {
    console.log(JSON.stringify(sessions, null, 2));
  } else {
    formatTable(sessions);
  }
}
