import { describe, expect, test } from "bun:test";
import type { SessionActivity } from "@codepiper/core";
import { filterSessions, libraryOrder } from "@codepiper/core/src/sessionLibrary";
import { buildSessionDisplayNameMap } from "../../lib/sessionPresentation";
import type { Session } from "../../types/api";
import {
  matchSessionTerms,
  nextWaiting,
  orderLiveSessions,
  parsePreferences,
  pinSession,
  sessionLabel,
  visitSession,
} from "./sessionOrder";

function session(id: string, timestamp: number, status: Session["status"] = "RUNNING"): Session {
  const date = new Date(timestamp).toISOString();
  return {
    id,
    provider: "claude-code",
    cwd: "/work/repo",
    createdAt: date,
    updatedAt: date,
    status,
  };
}

describe("session navigation", () => {
  test("waiting wins over pins and visits, with stable cycling after the five visible shortcuts", () => {
    const sessions = [
      session("saved", 9, "STOPPED"),
      session("crash", 8, "CRASHED"),
      session("newest", 7),
      session("starting", 6, "STARTING"),
      session("visited", 5),
      session("pinned", 4),
      session("permission", 3, "NEEDS_PERMISSION"),
      session("input", 2, "NEEDS_INPUT"),
      session("earliest", 2, "NEEDS_INPUT"),
    ];
    const preferences = {
      pinned: ["saved", "pinned", "permission"],
      recent: ["crash", "visited", "pinned"],
    };
    const { live, waiting } = orderLiveSessions(sessions, preferences);
    expect(live.map((row) => row.id)).toEqual([
      "earliest",
      "input",
      "permission",
      "pinned",
      "visited",
      "newest",
      "starting",
    ]);
    expect(nextWaiting(waiting)?.id).toBe("earliest");
    expect(nextWaiting(waiting, "visited")?.id).toBe("earliest");
    expect(nextWaiting(waiting, "earliest")?.id).toBe("input");
    expect(nextWaiting(waiting, "permission")?.id).toBe("earliest");
    expect(nextWaiting([waiting[0]], "earliest")).toBeUndefined();
    expect(nextWaiting([])).toBeUndefined();
    expect(orderLiveSessions(sessions, visitSession(preferences, "input")).waiting).toEqual(
      waiting
    );
    expect(sessions[0].id).toBe("saved");
  });

  test("multi-word search retains names from the full library and never searches private metadata", () => {
    const sessions = [
      session("saved", 1, "STOPPED"),
      {
        ...session("renamed", 3),
        metadata: { ui: { customName: "Fix typed routes" }, other: "nonsearchable" },
      },
      { ...session("branch-345", 4), cwd: "/projects/components/repo", tags: ["café"] },
    ];
    const names = buildSessionDisplayNameMap(sessions);
    const { live } = orderLiveSessions(sessions, parsePreferences(null));
    expect(matchSessionTerms(live, names, "   ")).toBe(live);
    expect(matchSessionTerms(live, names, "#Cafe\u0301 components CLAUDE CODE [2] 345")).toEqual([
      sessions[2],
    ]);
    expect(matchSessionTerms(live, names, "ROUTES  fix")).toEqual([sessions[1]]);
    expect(matchSessionTerms(live, names, "nonsearchable")).toEqual([]);
    expect(matchSessionTerms(live, names, "saved")).toEqual([]);
    expect(matchSessionTerms(live, names, "#components")).toEqual([]);
  });

  test("phrases stay in a single field, including unfinished searches and tags with spaces", () => {
    const first = { ...session("one", 1), cwd: "/work/backend", tags: ["needs review", "urgent"] };
    const second = { ...session("two", 2), cwd: "/work/frontend", tags: ["review", "needs"] };
    const rows = [first, second];
    const names = buildSessionDisplayNameMap(rows);
    expect(matchSessionTerms(rows, names, "needs review")).toEqual(rows);
    expect(matchSessionTerms(rows, names, '#"needs review"')).toEqual([first]);
    expect(matchSessionTerms(rows, names, '"needs review" Claude')).toEqual([first]);
    expect(matchSessionTerms(rows, names, '"needs rev')).toEqual([first]);
    expect(matchSessionTerms(rows, names, '"review needs"')).toEqual([]);
    expect(matchSessionTerms(rows, names, "review", "/work/frontend/")).toEqual([second]);
    expect(matchSessionTerms(rows, names, "", "/work")).toEqual([]);
  });

  test("worktree members match their original project and run without indexing prompts", () => {
    const member = {
      ...session("worker", 1),
      metadata: {
        worktree: { repoRoot: "/dev/checkout" },
        parallel: { id: "one", label: "Build variants" },
        launch: { args: ["private-prompt"] },
      },
    };
    const names = buildSessionDisplayNameMap([member]);
    expect(matchSessionTerms([member], names, "CHECKOUT VARIANTS")).toEqual([member]);
    expect(matchSessionTerms([member], names, "private-prompt")).toEqual([]);
    expect(
      matchSessionTerms(
        [{ ...member, metadata: { parallel: { label: 2 }, worktree: null } }],
        names,
        "variants"
      )
    ).toEqual([]);
  });

  test("reads only IDs and keeps ten unique recent visits independently of pins", () => {
    for (const input of [null, "{", "3", '{"pinned":"filename"}']) {
      expect(parsePreferences(input)).toEqual({ pinned: [], recent: [] });
    }
    let prefs = parsePreferences(
      JSON.stringify({
        pinned: ["one", "one", null, 1, "/etc/folder"],
        recent: ["two", {}, "not an id"],
        extra: "discarded",
      })
    );
    expect(prefs).toEqual({ pinned: ["one"], recent: ["two"] });
    prefs = pinSession(pinSession(prefs, "two"), "one");
    for (let i = 0; i < 13; i++) prefs = visitSession(prefs, String(i));
    prefs = visitSession(prefs, "8");
    expect(prefs.recent).toEqual(["8", "12", "11", "10", "9", "7", "6", "5", "4", "3"]);
    expect(visitSession(prefs, "8")).toBe(prefs);
    expect(prefs.pinned).toEqual(["two"]);
  });
});

test("the library puts the oldest pending request first and finds model and effort", () => {
  const old = {
    ...session("old", 1, "NEEDS_INPUT"),
    metadata: { launch: { model: "example-next", effort: "high" } },
  };
  const rows = [session("newer", 4), session("permission", 2, "NEEDS_PERMISSION"), old];
  const names = buildSessionDisplayNameMap(rows);
  expect(matchSessionTerms(rows, names, "EXAMPLE-Next high")).toEqual([old]);
  expect(rows.sort(libraryOrder).map((row) => row.id)).toEqual(["old", "permission", "newer"]);
});

test("a finished turn waits from its end, and an unknown state is never called running", () => {
  const at = (id: string, state: SessionActivity["state"], since: number) => ({
    ...session(id, 9),
    activity: { state, since: new Date(since).toISOString() },
  });
  const rows = [
    session("asks", 5, "NEEDS_PERMISSION"),
    at("codex", "unknown", 1),
    at("busy", "working", 2),
    at("failed", "failed", 6),
    at("done", "ready", 3),
    { ...at("ended", "ready", 1), status: "STOPPED" as const },
  ];
  const order = [...rows].sort(libraryOrder);
  expect(order.map((row) => row.id)).toEqual(["done", "asks", "failed", "busy", "codex", "ended"]);
  expect(order.map(sessionLabel)).toEqual([
    "Ready",
    "Needs permission",
    "Turn failed",
    "Working",
    "Terminal open",
    "Stopped",
  ]);
  const waiting = filterSessions(rows, { status: "waiting" });
  expect(waiting.map((row) => row.id)).toEqual(["asks", "failed", "done"]);
  expect(filterSessions(rows, { status: "Working" })).toEqual([rows[2]]);
});
