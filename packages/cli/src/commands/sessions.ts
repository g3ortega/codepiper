import { resolve } from "node:path";
import type { ProviderId, SessionHandle, SessionStatus } from "../../../core";
import { modelLabel, requestedModel } from "../../../core/src/launchModel";
import { isLaunchId, type SessionLaunch } from "../../../core/src/sessionLaunch";
import {
  buildSessionDisplayNameMap,
  filterSessions,
  getSessionDisplayName,
  isWaiting,
  libraryOrder,
  MAX_SESSION_QUERY_LENGTH,
  normalizeSessionTags,
} from "../../../core/src/sessionLibrary";
import { daemonFetch, daemonJson, getSocketPath, readJson } from "../lib/api";
import { commandValue } from "../lib/args";
import { formatAge, formatStatus, table, terminalText, truncate } from "../lib/format";

export interface SessionsOptions {
  socket: string;
  format: "table" | "json";
  provider?: ProviderId;
  status?: SessionStatus;
  kept?: boolean;
  waiting?: boolean;
  q?: string;
  project?: string;
  tag?: string;
  launchId?: string;
}

const VALID_FORMATS = ["table", "json"];

export function parseSessionsOptions(args: string[]): SessionsOptions {
  let socket = getSocketPath();
  let format: "table" | "json" | undefined;
  let launchId: string | undefined;
  let json = false;
  let kept = false;
  let waiting = false;
  let q: string | undefined;
  let project: string | undefined;
  let tag: string | undefined;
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
    } else if (arg === "--project") {
      if (lookup) throw new Error("Use --launch-id without filters.");
      if (project) throw new Error("Supply --project only once.");
      project = resolve(commandValue(args, i, arg));
      i++;
    } else if (arg === "--search" || arg === "--tag") {
      if (lookup) throw new Error("Use --launch-id without filters.");
      const value = commandValue(args, i, arg);
      if (arg === "--tag") {
        if (tag !== undefined) throw new Error("Supply --tag only once.");
        tag = normalizeSessionTags([value])[0];
      } else {
        if (q !== undefined || value.length > MAX_SESSION_QUERY_LENGTH)
          throw new Error(`Supply one search of up to ${MAX_SESSION_QUERY_LENGTH} characters.`);
        q = value;
      }
      i++;
    } else if (arg === "--kept") {
      if (kept) throw new Error("Supply --kept only once.");
      kept = true;
    } else if (arg === "--waiting") {
      waiting = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--socket" || arg === "-s") {
      socket = commandValue(args, i, arg);
      i++;
    } else if (arg === "--format" || arg === "-f") {
      const formatValue = commandValue(args, i, arg);
      i++;
      if (!VALID_FORMATS.includes(formatValue))
        throw new Error("Invalid format. Choose table or json.");
      format = formatValue as "table" | "json";
    } else if (arg === "--provider" || arg === "-p") {
      provider = commandValue(args, i, arg) as ProviderId;
      i++;
    } else if (arg === "--status") {
      status = commandValue(args, i, arg) as SessionStatus;
      i++;
    } else if (lookup) {
      throw new Error("Only --socket and output options can be used with --launch-id.");
    } else {
      throw new Error("Unknown argument. Check sessions --help.");
    }
  }
  if (lookup && (kept || waiting)) throw new Error("Use --launch-id without filters.");
  if (lookup && (!launchId || provider !== undefined || status !== undefined))
    throw new Error("Use --launch-id without provider or status filters.");
  if (json && format === "table") throw new Error("Choose --json or --format table.");
  const options: SessionsOptions = {
    socket,
    format: json ? "json" : (format ?? "table"),
  };
  if (launchId) options.launchId = launchId;
  if (kept) options.kept = true;
  if (waiting) options.waiting = true;
  if (q) options.q = q;
  if (project) options.project = project;
  if (tag) options.tag = tag;
  if (provider !== undefined) {
    options.provider = provider;
  }
  if (status !== undefined) {
    options.status = status;
  }

  return options;
}

type SessionRow = Omit<SessionHandle, "createdAt" | "updatedAt"> & {
  createdAt: string;
  updatedAt: string;
};

async function readLibrary(options: SessionsOptions) {
  const params = new URLSearchParams();
  if (options.provider) params.set("provider", options.provider);
  if (options.status) params.set("status", options.status);
  if (options.kept) params.set("kept", "1");
  const path = params.size ? `/sessions?${params}` : "/sessions";
  const { sessions } = await daemonJson<{ sessions: SessionRow[] }>(path, {
    method: "GET",
    socket: options.socket,
  });
  if (!Array.isArray(sessions)) throw new Error("The daemon did not return a session list.");
  if (options.kept && sessions.some((s) => s.kept !== true))
    throw new Error("The daemon does not support --kept. Update the daemon first.");
  const rows = sessions.map((s) => ({
    ...s,
    createdAt: new Date(s.createdAt),
    updatedAt: new Date(s.updatedAt),
  }));
  const names = buildSessionDisplayNameMap(rows);
  return {
    names,
    sessions: filterSessions(
      options.waiting ? rows.filter(isWaiting) : rows,
      {
        ...(options.q && { q: options.q }),
        ...(options.tag && { tag: options.tag }),
        ...(options.project && { project: options.project }),
      },
      names
    ),
  };
}

export async function listSessions(options: SessionsOptions): Promise<SessionHandle[]> {
  return (await readLibrary(options)).sessions;
}

function cell(value: string, max: number) {
  return truncate(terminalText(value).replace(/\s+/g, " "), max);
}

export function sessionTable(
  sessions: SessionHandle[],
  names = buildSessionDisplayNameMap(sessions)
) {
  if (!sessions.length) return "No sessions found.";
  const hasKept = sessions.some((s) => s.kept);
  const showModels = sessions.some((s) => requestedModel(s));
  const showTags = sessions.some((s) => s.tags?.length);
  const headings = [
    "ID",
    "NAME",
    "PROVIDER",
    "STATUS",
    ...(hasKept ? ["KEPT"] : []),
    ...(showModels ? ["REQUESTED"] : []),
    ...(showTags ? ["TAGS"] : []),
    "DIRECTORY",
    "UPDATED",
  ];
  const rows = [...sessions]
    .sort(libraryOrder)
    .map((s) => [
      cell(s.id.slice(0, 8), 8),
      cell(getSessionDisplayName(s, names), 26),
      cell(s.provider, 20),
      formatStatus(cell(sessionState(s), 20)),
      ...(hasKept ? [s.kept ? "yes" : ""] : []),
      ...(showModels ? [cell(modelLabel(requestedModel(s)), 36)] : []),
      ...(showTags ? [cell(s.tags?.join(", ") ?? "", 30)] : []),
      cell(s.cwd, 35),
      formatAge(s.updatedAt),
    ]);
  return table(headings, rows);
}

/** What the CLI does, when it says so. Codex and OpenCode only have an open terminal. */
function sessionState({ status, activity }: SessionHandle) {
  if (status !== "RUNNING" || !activity) return status;
  return activity.state === "unknown" ? "OPEN" : activity.state.toUpperCase();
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
  const { sessions, names } = await readLibrary(options);

  if (options.format === "json") {
    console.log(JSON.stringify(sessions, null, 2));
  } else {
    console.log(sessionTable(sessions, names));
  }
}
