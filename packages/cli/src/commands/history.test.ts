import { describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionActivity, SessionStatus } from "../../../core";
import type { HistoryPage } from "../../../core/src/history";
import { matchRecord } from "../lib/records";
import { formatHistory, parseHistoryOptions, runHistoryCommand } from "./history";
import { listSessions, parseSessionsOptions, sessionTable } from "./sessions";
import { runStopCommand } from "./stop";

const id = "caaef280-c3f3-49f2-9c4c-db981b214dde";
const short = id.slice(0, 8);
const page: HistoryPage = { entries: [], scanned: 75, head: 120, older: 44, newer: null };

describe("history command", () => {
  test("rejects invalid filters and cursors before daemon lookup", () => {
    for (const args of [
      [],
      ["--after", "0"],
      [short, "--unknown"],
      [id, id],
      [id, "--limit", "0"],
      [id, "--limit", "51"],
      [id, "--after", "-1"],
      [short, "--after", "1.5"],
      [short, "--before", "0"],
      [short, "--around", "1", "--search", "yes"],
      [id, "--events", "--role", "user"],
      [id, "--source", "pty"],
      [id, "--role", "other"],
      [id, "--before", "1", "--after", "0"],
      [id, "--before", "1", "--before", "2"],
      [id, "--search", "x".repeat(257)],
    ])
      expect(() => parseHistoryOptions(args)).toThrow();
    expect(
      parseHistoryOptions([
        id,
        "--events",
        "--source",
        "pty",
        "--after",
        "0",
        "--limit",
        "50",
        "--json",
      ]).query
    ).toEqual({ view: "events", source: "pty", after: 0, limit: 50 });
  });
  test("keeps cursors on an empty page and renders clipped Unicode without terminal controls", () => {
    expect(formatHistory(page)).toContain("--before 44");
    const line = formatHistory({
      ...page,
      entries: [
        {
          id: 8,
          timestamp: "2026-12-21",
          source: "transcript",
          type: "user",
          text: "hi\u001b[2J\n你好\u202e",
          clippedEnd: true,
          clippedStart: true,
        },
      ],
    });
    expect(line).toContain("…hi[2J\n你好…");
    expect(line).not.toContain("\u001b");
    expect(line).not.toContain("\u202e");
  });
  test("finds one session by the start of its ID or by its name, and never guesses", () => {
    const other = `${id.slice(0, -1)}a`;
    const rows = [
      { id, name: "API" },
      { id: other, name: "web" },
    ];
    expect(matchRecord("session", id.slice(0, 4), rows.slice(0, 1))).toBe(id);
    expect(matchRecord("session", other.toUpperCase(), rows)).toBe(other);
    expect(matchRecord("session", " api ", rows)).toBe(id);
    expect(() => matchRecord("session", short, rows)).toThrow("More than one");
    expect(() => matchRecord("session", "web", [...rows, { id: "x", name: "Web" }])).toThrow(
      "More than one"
    );
    for (const ref of [id.slice(0, 3), "ap", ""])
      expect(() => matchRecord("session", ref, rows)).toThrow("No session");
  });

  test("lists sessions that need an answer first, the longest wait at the top", () => {
    const row = (key: string, status: SessionStatus, minutes: number) => ({
      id: `${key}-0000000`,
      provider: "codex" as const,
      cwd: `/work/${key}`,
      status,
      tags: key === "b" ? ["urgent"] : [],
      createdAt: new Date(0),
      updatedAt: new Date(Date.now() - minutes * 60_000),
    });
    const text = sessionTable([
      row("a", "RUNNING", 0),
      row("b", "NEEDS_INPUT", 3),
      row("c", "NEEDS_PERMISSION", 150),
    ]);
    const lines = text.split("\n").slice(2);
    expect(lines.map((line) => line[0])).toEqual(["c", "b", "a"]);
    expect(lines.map((line) => line.trim().split(/\s+/).at(-1))).toEqual(["2h", "3m", "now"]);
    expect(lines[1]).toContain("urgent");
  });

  test("shows what a running session does, and only an open terminal when nobody knows", () => {
    const row = (id: string, state: SessionActivity["state"], status: SessionStatus) => ({
      id,
      provider: "codex" as const,
      cwd: "/work",
      status,
      activity: { state, since: new Date(0).toISOString() },
      createdAt: new Date(0),
      updatedAt: new Date(),
    });
    const text = sessionTable([
      row("aaaaaaaa", "working", "RUNNING"),
      row("bbbbbbbb", "unknown", "RUNNING"),
      row("cccccccc", "waiting", "NEEDS_PERMISSION"),
    ]);
    const line = (id: string) => text.split("\n").find((line) => line.startsWith(id));
    expect(line("aaaaaaaa")).toContain("WORKING");
    expect(line("bbbbbbbb")).toContain("OPEN");
    expect(line("cccccccc")).toContain("NEEDS_PERMISSION");
  });

  test("uses the selected socket to resolve an ID and keeps search text out of the request URL", async () => {
    const home = await mkdtemp(join(tmpdir(), "cp-hx-"));
    const unix = join(home, "s");
    const paths: string[] = [];
    const bodies: unknown[] = [];
    const session = {
      id,
      provider: "codex",
      status: "RUNNING",
      createdAt: new Date(),
      updatedAt: new Date(),
      cwd: "/home/test",
      tags: ["kept"],
      kept: true,
      metadata: { ui: { customName: "Receipt" }, launch: { model: "model-42", effort: "high" } },
    };
    const sessions = [session];
    const server = Bun.serve({
      unix,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        paths.push(`${request.method} ${path}`);
        if (path === "/sessions") return Response.json({ sessions });
        if (!path.endsWith("/history")) return Response.json({});
        const query = (await request.json()) as { before?: number };
        bodies.push(query);
        return Response.json(query.before ? { ...page, older: null } : page);
      },
    });
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      await runHistoryCommand([
        "-s",
        unix,
        short.toUpperCase(),
        "--search",
        "reply & amount",
        "--role",
        "assistant",
        "--json",
      ]);
      const post = `POST /sessions/${id}/history`;
      expect(paths).toEqual(["GET /sessions", post, post]);
      const query = { view: "logs", role: "assistant", q: "reply & amount" };
      expect(bodies).toEqual([query, { ...query, before: 44 }]);
      expect(JSON.parse(log.mock.calls[0]?.[0])).toEqual({ ...page, older: null, scanned: 150 });
      const results = await listSessions(
        parseSessionsOptions(["-s", unix, "--tag", "KEPT", "--search", "MODEL-42"])
      );
      expect(results).toHaveLength(1);
      const text = sessionTable(results);
      for (const word of [short, "KEPT", "yes", "Receipt", "model-42", "high effort"])
        expect(text).toContain(word);
      expect(paths.at(-1)).toBe("GET /sessions");
      await runStopCommand([short, "-s", unix]);
      expect(paths.at(-1)).toBe(`POST /sessions/${id}/stop`);
      const readCount = paths.length;
      await runHistoryCommand([id, "-s", unix, "--before", "9"]);
      expect(paths.length).toBe(readCount + 1);
      sessions.push({ ...session, id: `${id.slice(0, -1)}a` });
      await expect(runStopCommand([short, "-s", unix])).rejects.toThrow("More than one");
      expect(paths.at(-1)).toBe("GET /sessions");
    } finally {
      log.mockRestore();
      await server.stop(true);
      await rm(home, { recursive: true, force: true });
    }
  });
});
