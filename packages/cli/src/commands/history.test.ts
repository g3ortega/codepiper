import { describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HistoryPage } from "../../../core/src/history";
import { matchSessionId } from "../lib/sessionId";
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
      ["not/an/id"],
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
  test("rejects missing and ambiguous IDs", () => {
    expect(() => matchSessionId(short, [])).toThrow("No session");
    expect(() => matchSessionId(short, [id, `${id.slice(0, -1)}a`])).toThrow("More than one");
    expect(matchSessionId(short, [id])).toBe(id);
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
        if (path.endsWith("/history")) bodies.push(await request.json());
        return Response.json(page);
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
      expect(paths).toEqual(["GET /sessions", `POST /sessions/${id}/history`]);
      expect(bodies).toEqual([{ view: "logs", role: "assistant", q: "reply & amount" }]);
      expect(JSON.parse(log.mock.calls[0]?.[0])).toEqual(page);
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
      await runHistoryCommand([id, "-s", unix]);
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
