import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchLogs, followLogs, parseLogsOptions, runLogsCommand } from "./logs";

const sessionId = "abc123de-ffff-4000-8000-000000000001";
function event(
  id: number,
  type = "user",
  payload: unknown = { message: { content: `message ${id}` } },
  source = "transcript"
) {
  return { id, sessionId, timestamp: "2026-05-17T10:00:00Z", source, type, payload };
}

function output(onLine?: (value: string) => void) {
  const lines: string[] = [];
  const capture = spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    const value = args.join(" ");
    lines.push(value);
    onLine?.(value);
  });
  return { lines, [Symbol.dispose]: () => capture.mockRestore() };
}

describe("logs command", () => {
  describe("parseLogsOptions", () => {
    test("parses session ID", () => {
      const args = ["session-123"];
      const options = parseLogsOptions(args);

      expect(options.sessionId).toBe("session-123");
      expect(options.socket).toBe(process.env.CODEPIPER_SOCKET || "/tmp/codepiper.sock");
    });

    test("requires session ID", () => {
      const args: string[] = [];
      expect(() => parseLogsOptions(args)).toThrow("session-id is required");
    });

    test("parses socket path", () => {
      const args = ["session-123", "--socket", "/custom.sock"];
      const options = parseLogsOptions(args);

      expect(options.socket).toBe("/custom.sock");
    });

    test("parses follow flag", () => {
      const args = ["session-123", "--follow"];
      const options = parseLogsOptions(args);

      expect(options.follow).toBe(true);
    });

    test("parses tail count", () => {
      const args = ["session-123", "--tail", "50"];
      const options = parseLogsOptions(args);

      expect(options.tail).toBe(50);
    });

    test("defaults tail to 100", () => {
      const args = ["session-123"];
      const options = parseLogsOptions(args);

      expect(options.tail).toBe(100);
    });

    test("parses since event ID", () => {
      const args = ["session-123", "--since", "event-456"];
      const options = parseLogsOptions(args);

      expect(options.since).toBe("event-456");
    });

    test("parses format option", () => {
      const args = ["session-123", "--format", "json"];
      const options = parseLogsOptions(args);

      expect(options.format).toBe("json");
    });

    test("validates format value", () => {
      const args = ["session-123", "--format", "invalid"];
      expect(() => parseLogsOptions(args)).toThrow("Invalid format");
    });

    test("parses source/type filters and messages-only flag", () => {
      const args = ["session-123", "--source", "transcript", "--type", "assistant", "-m"];
      const options = parseLogsOptions(args);

      expect(options.source).toBe("transcript");
      expect(options.type).toBe("assistant");
      expect(options.showMessages).toBe(true);
    });
  });

  test("requires a safe non-negative integer count", () => {
    for (const count of ["-1", "30seconds", "1.5", "9007199254740992"]) {
      expect(() => parseLogsOptions([sessionId, "-n", count])).toThrow("--tail");
    }
    expect(parseLogsOptions([sessionId, "-n", "0"]).tail).toBe(0);
  });

  describe("event reader", () => {
    let directory: string;
    let socket: string;
    let server: Bun.Server<undefined>;
    let rows: ReturnType<typeof event>[];
    let requests: URL[];
    let onRead: (params: URLSearchParams) => void;

    beforeEach(async () => {
      directory = await mkdtemp(join(tmpdir(), "logs-"));
      socket = join(directory, "daemon.sock");
      requests = [];
      rows = [];
      onRead = () => {};
      server = Bun.serve({
        unix: socket,
        fetch(req) {
          const url = new URL(req.url);
          requests.push(url);
          if (req.method !== "GET") return new Response(null, { status: 405 });
          if (url.pathname === "/sessions")
            return Response.json({ sessions: [{ id: sessionId, cwd: "/work" }] });
          if (url.pathname !== `/sessions/${sessionId}/events`)
            return Response.json({ error: "Session not found" }, { status: 404 });
          const q = url.searchParams;
          onRead(q);
          const result = rows.filter(
            (row) =>
              row.id > Number(q.get("since") ?? 0) &&
              row.id < Number(q.get("before") ?? Number.MAX_SAFE_INTEGER) &&
              (!q.has("source") || row.source === q.get("source")) &&
              (!q.has("type") || row.type === q.get("type"))
          );
          if (q.get("order") === "desc") result.reverse();
          const limit = Math.min(500, Number(q.get("limit") ?? 500));
          return Response.json({ events: result.slice(0, limit), hasMore: result.length > limit });
        },
      });
    });

    afterEach(async () => {
      await server?.stop(true);
      await rm(directory, { recursive: true, force: true });
    });

    test("returns the newest 100 of 150 events in chronological order", async () => {
      rows = Array.from({ length: 150 }, (_, i) => event(i + 1));
      using log = output();
      await runLogsCommand([
        sessionId.slice(0, 8),
        "--socket",
        socket,
        "--tail",
        "100",
        "--format",
        "json",
      ]);
      const result = JSON.parse(log.lines.join("\n")) as { id: number }[];
      expect(result.map((row) => row.id)).toEqual(rows.slice(-100).map((row) => row.id));
      expect(requests.map((req) => req.pathname)).toEqual([
        "/sessions",
        `/sessions/${sessionId}/events`,
      ]);
      expect(requests[1]?.searchParams.get("order")).toBe("desc");
    });

    test("preserves since, source and type and handles empty ranges", async () => {
      rows = [event(1), event(2, "assistant"), event(3), event(4, "user", {}, "hook")];
      const options = parseLogsOptions([
        sessionId,
        "-s",
        socket,
        "--since",
        "1",
        "--type",
        "user",
        "--source",
        "transcript",
        "-n",
        "50",
      ]);
      expect(await fetchLogs(options)).toEqual({ events: [rows[2]], more: false });
      expect(Object.fromEntries(requests[0]?.searchParams ?? [])).toEqual({
        since: "1",
        order: "asc",
        source: "transcript",
        type: "user",
        limit: "50",
      });
      expect((await fetchLogs({ ...options, since: "4" })).events).toEqual([]);
    });

    test("--since reads forward without a gap, and says when more events follow", async () => {
      rows = Array.from({ length: 1300 }, (_, i) => event(i + 1));
      const read = async (...flags: string[]) => {
        using log = output();
        const notice = spyOn(console, "error").mockImplementation(() => {});
        await runLogsCommand([sessionId, "-s", socket, "--format", "json", ...flags]);
        const ids = (JSON.parse(log.lines.join("\n")) as { id: number }[]).map((row) => row.id);
        const notices = notice.mock.calls.flat();
        notice.mockRestore();
        return { from: ids[0], to: ids.at(-1), count: ids.length, notices };
      };
      expect(await read("--since", "100")).toEqual({
        from: 101,
        to: 200,
        count: 100,
        notices: ["More events follow. Continue with --since 200."],
      });
      expect(await read("--since", "100", "-n", "5000")).toEqual({
        from: 101,
        to: 1300,
        count: 1200,
        notices: [],
      });
      expect(await read("-n", "1200")).toMatchObject({ from: 101, to: 1300, notices: [] });
    });

    test("--follow --since starts with the first event after that ID", async () => {
      rows = Array.from({ length: 450 }, (_, i) => event(i + 1));
      const controller = new AbortController();
      const ids: number[] = [];
      using _log = output((line) => {
        ids.push((JSON.parse(line) as { id: number }).id);
        if (ids.at(-1) === 450) controller.abort();
      });
      const args = [sessionId, "-s", socket, "-f", "--since", "20", "--format", "json"];
      const options = parseLogsOptions(args);
      await followLogs(options, AbortSignal.any([controller.signal, AbortSignal.timeout(2500)]));
      expect(ids).toEqual(Array.from({ length: 430 }, (_, i) => i + 21));
    });

    test("reports a missing session and a disconnected socket", async () => {
      const options = parseLogsOptions(["missing", "--socket", socket]);
      await expect(fetchLogs(options)).rejects.toThrow("Session not found");
      await expect(
        fetchLogs({ ...options, socket: join(directory, "missing.sock") })
      ).rejects.toThrow("Failed to connect to daemon");
    });

    test("pretty output cuts long text and names tool output, hooks and other events", async () => {
      rows = [
        event(1, "assistant", { message: { content: [{ type: "text", text: "A".repeat(220) }] } }),
        event(2, "user", { message: { content: "hello" } }),
        event(3, "Notification", { hook_event_name: "permission_prompt" }, "hook"),
        event(4, "status", { ok: true }, "statusline"),
        event(5, "user", { message: { content: [{ type: "tool_result", content: "42 files" }] } }),
      ];
      using log = output();
      await runLogsCommand([sessionId, "-s", socket]);
      const text = log.lines.join("\n");
      expect(text).toContain(`transcript  assistant\n${"A".repeat(200)}…\n`);
      expect(text).toContain("transcript  user\nhello");
      expect(text).toContain("hook  Notification\n");
      expect(text).toContain('{"ok":true}');
      expect(text).toContain("transcript  tool\n42 files");
      expect(text).toContain("Total: 5 event(s)");
    });

    for (const flags of [["--format", "text"], ["--messages"]]) {
      test(`${flags.join(" ")} shows only the words of the person and the assistant`, async () => {
        rows = [
          event(1, "user", {
            message: {
              content: [
                { type: "tool_result", content: [{ type: "text", text: "tool output" }] },
                { type: "text", text: "Where are we?" },
              ],
            },
          }),
          event(2, "assistant", {
            message: {
              content: [
                null,
                { type: "thinking", text: "hidden" },
                { type: "text", text: "Done." },
              ],
            },
          }),
          event(3, "assistant", { content: { type: "text", text: "Nested answer" } }),
          event(4, "Notification", { type: "unrelated" }, "hook"),
        ];
        using log = output();
        await runLogsCommand([sessionId, "-s", socket, ...flags]);
        const text = log.lines.join("\n");
        expect(text).toContain("  user\n");
        expect(text).toContain("  assistant\n");
        expect(text).not.toContain("tool output");
        expect(text).toContain("Where are we?");
        expect(text).toContain("Done.");
        expect(text).toContain("Nested answer");
        expect(text).not.toContain("hidden");
        expect(text).not.toContain("[object Object]");
        expect(text).toContain("Total: 3 message(s)");
        expect(text).not.toContain("event(s)");
      });
    }

    test("follow starts with the requested tail and drains bursts without gaps or duplicates", async () => {
      rows = Array.from({ length: 150 }, (_, i) => event(i + 1));
      const controller = new AbortController();
      const ids: number[] = [];
      using _log = output((line) => {
        const row = JSON.parse(line) as { id: number };
        ids.push(row.id);
        if (row.id === 551) controller.abort();
      });
      onRead = (q) => {
        if (q.get("since") === "150" && rows.length === 150) {
          rows.push(...Array.from({ length: 401 }, (_, i) => event(151 + i)));
          rows.splice(151, 0, event(151));
        }
      };
      const options = parseLogsOptions([
        sessionId,
        "-s",
        socket,
        "--follow",
        "-n",
        "2",
        "--format",
        "json",
        "--source",
        "transcript",
        "--type",
        "user",
      ]);
      await followLogs(options, AbortSignal.any([controller.signal, AbortSignal.timeout(2500)]));
      expect(ids).toEqual(Array.from({ length: 403 }, (_, i) => 149 + i));
      expect(requests.map(({ searchParams: q }) => [q.get("order"), q.get("since")])).toEqual([
        ["desc", null],
        ["asc", "150"],
        ["asc", "349"],
        ["asc", "549"],
      ]);
      expect(
        requests.every(
          ({ searchParams: q }) => q.get("source") === "transcript" && q.get("type") === "user"
        )
      ).toBe(true);
    });

    for (const start of [0, 12]) {
      test(`following a zero tail starts after ${start} and honors --messages`, async () => {
        rows = Array.from({ length: start }, (_, i) => event(i + 1));
        onRead = (q) => {
          if (q.get("order") === "asc" && rows.length === start) {
            rows.push(event(start + 1, "Notification", { event: "skip" }, "hook"));
            rows.push(event(start + 2, "assistant", { message: { content: "New answer" } }));
          }
        };
        const controller = new AbortController();
        using log = output((value) => {
          if (value.includes("New answer")) controller.abort();
        });
        const options = parseLogsOptions([
          sessionId,
          "-s",
          socket,
          "-f",
          "--tail",
          "0",
          "--messages",
        ]);
        expect((await fetchLogs(options)).events).toEqual([]);
        await followLogs(options, AbortSignal.any([controller.signal, AbortSignal.timeout(2500)]));
        expect(log.lines).toHaveLength(1);
        expect(log.lines[0]).toContain("assistant");
        expect(log.lines[0]).toContain("New answer");
        expect(requests.map(({ searchParams: q }) => q.get("since"))).toEqual([
          null,
          String(start),
        ]);
      });
    }

    test("JSON output escapes the control characters that a terminal acts on", async () => {
      rows = [event(1, "user", { message: { content: "\u009b2J \u007f" } })];
      using log = output();
      await runLogsCommand([sessionId, "-s", socket, "--format", "json"]);
      const text = log.lines.join("\n");
      expect(text).toContain('"\\u009b2J \\u007f"');
      expect(JSON.parse(text)).toEqual(rows);
    });

    test("pretty output handles nested tool results and strips terminal controls", async () => {
      rows = [
        event(1, "user", {
          message: {
            content: [
              { type: "tool_result", content: { answer: 42 } },
              { type: "text", text: "\u001b[2JReady\u202e" },
            ],
          },
        }),
      ];
      using log = output();
      await runLogsCommand([sessionId, "-s", socket]);
      const text = log.lines.join("\n");
      expect(text).toContain('{"answer":42}');
      expect(text).toContain("Ready");
      expect(text).not.toContain("[object Object]");
      expect(text).not.toContain("\u001b");
      expect(text).not.toContain("\u202e");
    });
  });
});
