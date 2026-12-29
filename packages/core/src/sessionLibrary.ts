import { isRecord } from "./isRecord";
import { requestedModel } from "./launchModel";
import type { SessionHandle, SessionStatus } from "./types";

// The daemon uses Date objects and the dashboard receives ISO strings.
type Session = Pick<
  SessionHandle,
  "id" | "provider" | "cwd" | "status" | "activity" | "tags" | "kept" | "metadata" | "observed"
> & {
  createdAt: Date | string;
};

export const MAX_SESSION_TAGS = 12;
export const MAX_SESSION_TAG_LENGTH = 32;
export const MAX_SESSION_QUERY_LENGTH = 256;

export interface SessionListQuery {
  q?: string;
  project?: string;
  tag?: string;
  kept?: boolean;
  provider?: string;
  /** A status, an activity, or "waiting" for every session that needs a person. */
  status?: string;
}

export class SessionTagError extends Error {}

function searchText(value: string): string {
  return value.trim().replace(/\s+/gu, " ").toLowerCase().normalize("NFC");
}

export function normalizeSessionTags(input: unknown): string[] {
  if (!Array.isArray(input)) {
    throw new SessionTagError("Supply tags as an array of strings.");
  }
  if (input.length > MAX_SESSION_TAGS) {
    throw new SessionTagError(`Use up to ${MAX_SESSION_TAGS} tags per session.`);
  }

  const tags = new Set<string>();
  for (const value of input) {
    if (typeof value !== "string" || /[,\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(value)) {
      throw new SessionTagError("Use text without commas or control characters for each tag.");
    }
    const tag = searchText(value);
    if (!tag || /^[\s\p{Default_Ignorable_Code_Point}]+$/u.test(tag)) {
      throw new SessionTagError("Enter a name for each tag.");
    }
    if ([...tag].length > MAX_SESSION_TAG_LENGTH) {
      throw new SessionTagError(`Use up to ${MAX_SESSION_TAG_LENGTH} characters per tag.`);
    }
    tags.add(tag);
  }
  return [...tags];
}

export function filterSessions<T extends Session>(
  sessions: T[],
  query: SessionListQuery,
  displayNames?: Map<string, string>
): T[] {
  const search = searchText(query.q ?? "");
  const tag = searchText(query.tag ?? "");
  const provider = searchText(query.provider ?? "");
  const status = searchText(query.status ?? "");
  const project = query.project && projectPath(query.project);
  // Default labels like "repo [2]" must refer to the entire library even when filtered.
  const names = search ? (displayNames ?? buildSessionDisplayNameMap(sessions)) : undefined;
  return sessions.filter((session) => {
    if (query.kept && !session.kept) return false;
    if (project && sessionProjectPath(session) !== project) return false;
    if (status === "waiting" ? !isWaiting(session) : status && !hasStatus(session, status))
      return false;
    if (provider && searchText(session.provider) !== provider) return false;
    if (tag && !session.tags?.includes(tag)) return false;
    if (!search) return true;

    const { root, branch, run } = sessionProject(session);
    const choice = requestedModel(session);
    return [
      root,
      branch,
      run?.label ?? "",
      session.id,
      getSessionDisplayName(session, names),
      session.cwd,
      session.provider,
      session.provider.replace(/[-_]/g, " "),
      choice?.model ?? "",
      choice?.effort ?? "",
      ...(choice?.fallbackModels ?? []),
      session.observed?.model ?? "",
      session.observed?.effort ?? "",
      ...(session.tags ?? []),
    ].some((value) => searchText(value).includes(search));
  });
}

const hasStatus = ({ status, activity }: Session, wanted: string) =>
  status.toLowerCase() === wanted || activity?.state === wanted;

/** Nothing goes on until a person answers or sends the next prompt. */
export const isWaiting = ({ status, activity }: Pick<Session, "status" | "activity">) =>
  status === "NEEDS_PERMISSION" ||
  status === "NEEDS_INPUT" ||
  (status === "RUNNING" && (activity?.state === "ready" || activity?.state === "failed"));

const statusOrder: Partial<Record<SessionStatus, number>> = {
  RUNNING: 1,
  STARTING: 2,
  STOPPED: 3,
  CRASHED: 4,
};

type Dated = Session & { updatedAt: Date | string };

const waitBegan = ({ activity, updatedAt }: Dated) =>
  Number(new Date(activity?.since ?? updatedAt));

export function waitingOrder(a: Dated, b: Dated) {
  return waitBegan(a) - waitBegan(b) || a.id.localeCompare(b.id);
}

/** Sessions that need a person come first, the longest wait at the top. */
export function libraryOrder(a: Dated, b: Dated) {
  const rank = (session: Dated) => (isWaiting(session) ? 0 : (statusOrder[session.status] ?? 5));
  const diff = rank(a) - rank(b);
  if (diff) return diff;
  return isWaiting(a)
    ? waitingOrder(a, b)
    : Number(new Date(b.createdAt)) - Number(new Date(a.createdAt)) || a.id.localeCompare(b.id);
}

function normalizeLabel(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function getSessionCustomName(session: Pick<Session, "metadata">): string | null {
  if (!isRecord(session.metadata)) {
    return null;
  }

  const ui = session.metadata.ui;
  if (!isRecord(ui) || typeof ui.customName !== "string") {
    return null;
  }

  return normalizeLabel(ui.customName);
}

/** Metadata with the name set, or removed when it is null. */
export function withSessionCustomName(
  metadata: Session["metadata"],
  customName: string | null
): Record<string, unknown> {
  const { ui, ...rest } = metadata ?? {};
  const { customName: _, ...nextUi } = isRecord(ui) ? ui : {};
  if (customName) nextUi.customName = customName;
  return Object.keys(nextUi).length > 0 ? { ...rest, ui: nextUi } : rest;
}

export function sessionProject(session: Pick<Session, "metadata">) {
  const worktree = session.metadata?.worktree;
  const run = session.metadata?.parallel;
  return {
    root: isRecord(worktree) && typeof worktree.repoRoot === "string" ? worktree.repoRoot : "",
    branch: isRecord(worktree) && typeof worktree.branch === "string" ? worktree.branch : "",
    run:
      isRecord(run) &&
      typeof run.id === "string" &&
      run.id &&
      typeof run.label === "string" &&
      run.label
        ? { id: run.id, label: run.label, index: run.index }
        : undefined,
  };
}

function projectPath(path: string) {
  return path.replace(/\/+$/, "") || "/";
}

/** Only a managed worktree has a known parent repository. Other sessions use the launch folder. */
export function sessionProjectPath(session: Pick<Session, "metadata" | "cwd">) {
  return projectPath(sessionProject(session).root || session.cwd);
}

export function defaultSessionName(session: Pick<Session, "metadata" | "cwd">) {
  const { root, branch, run } = sessionProject(session);
  const slot = run?.index;
  if (run && typeof slot === "number" && Number.isInteger(slot) && slot >= 0 && slot < 4) {
    return `${run.label} · ${String.fromCharCode(65 + slot)}`;
  }
  if (root && branch) return `${getSessionDefaultLabel(root)} · ${branch}`;
  return getSessionDefaultLabel(session.cwd);
}

export function getSessionDefaultLabel(cwd: string): string {
  const sanitized = cwd.replace(/[\\/]+$/, "");
  if (!sanitized) {
    return cwd || "session";
  }

  const segments = sanitized.split(/[\\/]/).filter(Boolean);
  return segments[segments.length - 1] ?? sanitized;
}

export function buildSessionDisplayNameMap(sessions: Session[]): Map<string, string> {
  const labels = new Map<string, string>();
  const groupedDefaults = new Map<string, string[]>();

  const sorted = [...sessions].sort((a, b) => {
    const createdDiff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    if (createdDiff !== 0) return createdDiff;
    return a.id.localeCompare(b.id);
  });

  for (const session of sorted) {
    const customName = getSessionCustomName(session);
    if (customName) {
      labels.set(session.id, customName);
      continue;
    }

    const baseLabel = defaultSessionName(session);
    const group = groupedDefaults.get(baseLabel);
    if (group) {
      group.push(session.id);
    } else {
      groupedDefaults.set(baseLabel, [session.id]);
    }
  }

  for (const [baseLabel, ids] of groupedDefaults) {
    ids.forEach((id, index) => {
      labels.set(id, ids.length === 1 ? baseLabel : `${baseLabel} [${index + 1}]`);
    });
  }

  return labels;
}

export function getSessionDisplayName(
  session: Session,
  displayNameMap?: Map<string, string>
): string {
  return (
    displayNameMap?.get(session.id) ?? getSessionCustomName(session) ?? defaultSessionName(session)
  );
}
