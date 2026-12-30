import { describe, expect, test } from "bun:test";
import {
  buildSessionDisplayNameMap,
  filterSessions,
  getSessionDisplayName,
  MAX_SESSION_TAG_LENGTH,
  MAX_SESSION_TAGS,
  normalizeSessionTags,
  SessionTagError,
} from "./sessionLibrary";
import type { SessionHandle } from "./types";

describe("session tags", () => {
  test("normalizes whitespace, case and composed Unicode in the original order", () => {
    expect(
      normalizeSessionTags(["  NEXT   Week ", "Café", "CAFE\u0301", "next week", "紧急"])
    ).toEqual(["next week", "café", "紧急"]);
    expect(normalizeSessionTags([])).toEqual([]);
  });

  test("enforces the submitted count and counts Unicode code points after normalization", () => {
    const atLimit = "📎".repeat(MAX_SESSION_TAG_LENGTH);
    expect(normalizeSessionTags([atLimit])).toEqual([atLimit]);
    expect(() => normalizeSessionTags([`${atLimit}a`])).toThrow(SessionTagError);
    const tags = Array.from({ length: MAX_SESSION_TAGS }, (_, i) => `label ${i}`);
    expect(normalizeSessionTags(tags)).toEqual(tags);
    expect(() => normalizeSessionTags([...tags, "label 0"])).toThrow(SessionTagError);
  });

  test("rejects malformed entries rather than silently dropping or splitting them", () => {
    for (const value of [
      null,
      "tag",
      [false],
      [{}],
      ["  "],
      ["\u200b"],
      ["a,b"],
      ["a\nb"],
      ["ends\t"],
      ["ab\u0000cd"],
      ["\ud800"],
      ["\u202eabcd"],
    ]) {
      expect(() => normalizeSessionTags(value)).toThrow(SessionTagError);
    }
  });
});

describe("session library filters", () => {
  const base: SessionHandle = {
    id: "39d0-first",
    createdAt: new Date(1),
    updatedAt: new Date(2),
    provider: "claude-code",
    cwd: "/work/100%_real/repo",
    status: "STOPPED",
    tags: ["review", "on hold"],
  };
  const sessions = [
    { ...base, id: "second", provider: "codex", createdAt: new Date(2), tags: ["preview"] },
    base,
    {
      ...base,
      id: "third",
      cwd: "/other",
      metadata: { ui: { customName: "Alpha Team" }, unrelated: "unsearchable" },
      tags: [],
    },
  ];

  test("resolves numbered names across the full list before filtering and handles browser dates", () => {
    const web = sessions.map((session) => ({
      ...session,
      createdAt: session.createdAt.toISOString(),
    }));
    expect(buildSessionDisplayNameMap(web)).toEqual(buildSessionDisplayNameMap(sessions));
    expect(filterSessions(web, { q: "REPO [2]", provider: "codeX" })).toEqual([web[0]]);
    expect(filterSessions(web, { q: "repo [1]", tag: "preview" })).toEqual([]);
    expect(filterSessions(web, { q: "alpha team" })).toEqual([web[2]]);
  });

  test("uses the run label and slot instead of a UUID even after partial launches", () => {
    const worktree = { repoRoot: "/workspace/shop", branch: "rounding" };
    const parallel = { id: "run", label: "Tax rules", index: 2 };
    const a = { ...base, metadata: { worktree, parallel } };
    const b = {
      ...base,
      id: "second",
      metadata: { worktree, parallel, ui: { customName: "Audit receipts" } },
    };
    expect(getSessionDisplayName(a)).toBe("Tax rules · C");
    expect(getSessionDisplayName(b)).toBe("Audit receipts");
    expect(getSessionDisplayName({ ...base, metadata: { worktree } })).toBe("shop · rounding");
    expect(filterSessions([a, b], { q: "workspace/shop" })).toEqual([a, b]);
    expect(filterSessions([a, b], { q: "tax rules" })).toEqual([a, b]);
    expect(
      getSessionDisplayName({ ...base, metadata: { parallel: { ...parallel, index: -1 } } })
    ).toBe("repo");
  });

  test("combines exact filters and searches only visible fields with literal matching", () => {
    expect(filterSessions(sessions, {})).toEqual(sessions);
    expect(filterSessions(sessions, { q: "39D0" })).toEqual([base]);
    expect(filterSessions(sessions, { q: "%_" })).toEqual(sessions.slice(0, 2));
    expect(filterSessions(sessions, { q: "unsearchable" })).toEqual([]);
    expect(filterSessions(sessions, { q: "review" })).toEqual(sessions.slice(0, 2));
    expect(
      filterSessions(sessions, { q: " CLAUDE CODE ", status: "stopped", tag: " On  HOLD " })
    ).toEqual([base]);
    expect(filterSessions(sessions, { tag: "review", status: "running" })).toEqual([]);
    expect(filterSessions(sessions, { provider: "claude" })).toEqual([]);
    expect(filterSessions(sessions, { tag: "all" })).toEqual([]);
  });

  test("a project includes its managed worktrees without guessing by name or prefix", () => {
    const worktree = { repoRoot: "/home/Work/shop", branch: "tax/receipts" };
    const candidate = {
      ...base,
      id: "candidate",
      cwd: "/scratch/candidate",
      metadata: {
        worktree,
        ui: { customName: "Audit" },
        launch: { model: "large", fallbackModels: ["backup-model"] },
      },
      observed: { model: "alternate-model", effort: "high", at: new Date(1).toISOString() },
    };
    const main = { ...base, id: "main", cwd: "/home/Work/shop/" };
    const rows = [
      candidate,
      main,
      ...["/elsewhere/shop", "/home/work/shop", "/home/Work/shop/tests", "/home/Work/shop-old"].map(
        (cwd) => ({ ...base, id: cwd, cwd })
      ),
    ];
    expect(filterSessions(rows, { project: "/home/Work/shop/" })).toEqual([candidate, main]);
    expect(filterSessions(rows, { project: candidate.cwd })).toEqual([]);
    expect(filterSessions(rows, { project: "/home/work/shop" })).toEqual([rows[3]]);
    expect(filterSessions([{ ...base, cwd: "/" }], { project: "/" })).toHaveLength(1);
    for (const q of ["audit", "tax/Receipts", "backup-model", "alternate-model", "high"]) {
      expect(filterSessions(rows, { project: worktree.repoRoot, q })).toEqual([candidate]);
    }
  });
});
