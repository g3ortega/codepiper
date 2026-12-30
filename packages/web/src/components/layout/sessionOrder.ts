import type { SessionActivity } from "@codepiper/core";
import { filterSessions, isWaiting, waitingOrder } from "@codepiper/core/src/sessionLibrary";
import { isActiveSession } from "../../lib/utils";
import type { Session } from "../../types/api";

export interface SessionPreferences {
  pinned: string[];
  recent: string[];
}

export const PREFERENCES_KEY = "codepiper.session-navigation.v1";
const RECENT_LIMIT = 10;

function ids(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(value.filter((id) => typeof id === "string" && /^[a-z0-9-]{1,128}$/i.test(id))),
  ];
}

export function parsePreferences(value: string | null): SessionPreferences {
  try {
    const saved = JSON.parse(value ?? "null");
    return { pinned: ids(saved?.pinned), recent: ids(saved?.recent).slice(0, RECENT_LIMIT) };
  } catch {
    return { pinned: [], recent: [] };
  }
}

export function visitSession(previous: SessionPreferences, id: string): SessionPreferences {
  if (previous.recent[0] === id) return previous;
  return {
    ...previous,
    recent: [id, ...previous.recent.filter((item) => item !== id)].slice(0, RECENT_LIMIT),
  };
}

export function pinSession(previous: SessionPreferences, id: string): SessionPreferences {
  const pinned = previous.pinned.includes(id)
    ? previous.pinned.filter((item) => item !== id)
    : [id, ...previous.pinned];
  return { ...previous, pinned };
}

export function orderLiveSessions(sessions: Session[], preferences: SessionPreferences) {
  const pins = new Map(preferences.pinned.map((id, index) => [id, index]));
  const recent = new Map(preferences.recent.map((id, index) => [id, index]));
  const waiting: Session[] = [];
  const other: Session[] = [];
  for (const session of sessions) {
    if (!isActiveSession(session)) continue;
    (isWaiting(session) ? waiting : other).push(session);
  }

  // Visiting or pinning a waiting session must not change the order of the next jump.
  waiting.sort(waitingOrder);
  const rank = (id: string) => pins.get(id) ?? pins.size + (recent.get(id) ?? recent.size);
  other.sort(
    (a, b) =>
      rank(a.id) - rank(b.id) ||
      Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
      a.id.localeCompare(b.id)
  );
  return { live: [...waiting, ...other], waiting, pins, recent };
}

export function nextWaiting(waiting: Session[], currentTerminalId?: string) {
  const index = waiting.findIndex((session) => session.id === currentTerminalId);
  if (index === 0 && waiting.length === 1) return undefined;
  return waiting[index + 1] ?? waiting[0];
}

export function matchSessionTerms(
  rows: Session[],
  names: Map<string, string>,
  input: string,
  project = ""
) {
  let matches = project ? filterSessions(rows, { project }, names) : rows;
  // Also match while a user is still typing the closing quote.
  for (const term of input.match(/#?"[^"]*"?|\S+/gu) ?? []) {
    const word = term.replace(/^(#?)"([^"]*)"?$/u, "$1$2");
    if (word.startsWith("#") && word.length > 1) {
      const tag = word.slice(1).toLowerCase().normalize("NFC").replace(/\s+/gu, " ");
      matches = matches.filter((session) => session.tags?.some((value) => value.includes(tag)));
    } else if (word) {
      matches = filterSessions(matches, { q: word }, names);
    }
    if (!matches.length) break;
  }
  return matches;
}

export function sessionPath(session: Session, tab: "terminal" | "git" | "logs" = "terminal") {
  return `/sessions/${encodeURIComponent(session.id)}/${tab}`;
}

export const statusLabels = {
  NEEDS_PERMISSION: "Needs permission",
  NEEDS_INPUT: "Needs input",
  STARTING: "Starting",
  RUNNING: "Running",
  STOPPED: "Stopped",
  CRASHED: "Crashed",
} satisfies Record<Session["status"], string>;

export const activityLabels = {
  working: "Working",
  ready: "Ready",
  waiting: statusLabels.NEEDS_PERMISSION,
  failed: "Turn failed",
  unknown: "Terminal open",
} satisfies Record<SessionActivity["state"], string>;

/** What the CLI does, when that is known. Otherwise whether its terminal runs. */
export function sessionLabel({ status, activity }: Session) {
  const live = status === "RUNNING" || status === "NEEDS_INPUT";
  return live && activity ? activityLabels[activity.state] : statusLabels[status];
}

export function sessionVariant(session: Session) {
  const { status, activity } = session;
  if (status === "CRASHED") return "destructive";
  if (isWaiting(session)) return activity?.state === "failed" ? "destructive" : "warning";
  return status === "RUNNING" && activity?.state !== "unknown" ? "success" : "secondary";
}
