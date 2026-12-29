import { filterSessions } from "@codepiper/core/src/sessionLibrary";
import { isActiveSession, needsAttention } from "../../lib/utils";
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
    (needsAttention(session) ? waiting : other).push(session);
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

function waitingOrder(a: Session, b: Session) {
  return Date.parse(a.updatedAt) - Date.parse(b.updatedAt) || a.id.localeCompare(b.id);
}

const statusOrder = {
  NEEDS_PERMISSION: 0,
  NEEDS_INPUT: 0,
  RUNNING: 1,
  STARTING: 2,
  STOPPED: 3,
  CRASHED: 4,
};

export function libraryOrder(a: Session, b: Session) {
  const rank = statusOrder[a.status] ?? 5;
  const diff = rank - (statusOrder[b.status] ?? 5);
  if (diff) return diff;
  return rank === 0
    ? waitingOrder(a, b)
    : Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id);
}

export function nextWaiting(waiting: Session[], currentTerminalId?: string) {
  const index = waiting.findIndex((session) => session.id === currentTerminalId);
  if (index === 0 && waiting.length === 1) return undefined;
  return waiting[index + 1] ?? waiting[0];
}

export function matchLiveSessions(live: Session[], names: Map<string, string>, input: string) {
  if (!input.trim()) return live;
  return input
    .trim()
    .split(/\s+/u)
    .reduce((matches, word) => {
      if (word.startsWith("#") && word.length > 1) {
        const tag = word.slice(1).toLowerCase().normalize("NFC");
        return matches.filter((session) => session.tags?.some((value) => value.includes(tag)));
      }
      return filterSessions(matches, { q: word }, names);
    }, live);
}

export function sessionPath(session: Session, tab: "terminal" | "git" = "terminal") {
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

export function statusVariant(status: Session["status"]) {
  switch (status) {
    case "RUNNING":
      return "success";
    case "STARTING":
      return "warning";
    case "CRASHED":
      return "destructive";
    case "NEEDS_PERMISSION":
    case "NEEDS_INPUT":
      return "default";
    default:
      return "secondary";
  }
}
