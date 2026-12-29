import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventBus } from "@codepiper/core";
import type { HistoryPage, HistoryQuery } from "@codepiper/core/src/history";
import { Database, type EventSource } from "../db/db";
import { SessionManager } from "../sessions/sessionManager";
import { createServer, type DaemonServer } from "./server";

function cursor(value: number | null) {
  if (value === null) throw new Error("Missing history cursor");
  return value;
}

describe("session history", () => {
  let directory: string;
  let socket: string;
  let db: Database;
  let server: DaemonServer;

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "history-"));
    socket = join(directory, "socket");
    db = new Database();
    await db.init();
    for (const id of ["saved", "other", "codex"]) {
      db.createSession({
        id,
        provider: id === "codex" ? "codex" : "claude-code",
        cwd: "/project",
        status: "STOPPED",
      });
    }
    const bus = new EventBus();
    server = await createServer(socket, new SessionManager(db, bus), db, bus);
  });

  afterEach(async () => {
    await server?.stop();
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  function add(
    type: string,
    payload: Record<string, unknown>,
    source: EventSource = "transcript",
    sessionId = "saved"
  ) {
    return db.insertEvent({ sessionId, source, type, payload, timestamp: new Date(1) });
  }

  function post(body: unknown, id = "saved") {
    return fetch(`http://localhost/sessions/${id}/history`, {
      method: "POST",
      unix: socket,
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  }

  async function history(query: Partial<HistoryQuery> = {}) {
    const res = await post({ view: "logs", ...query });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    return (await res.json()) as HistoryPage;
  }

  test("continues across two metadata-only scans and polls from an empty history", async () => {
    const first = await history();
    expect(first).toEqual({ entries: [], older: null, newer: null, scanned: 0, head: 0 });
    const start = add("user", { content: "one" });
    for (let i = 0; i < 2050; i++) add("progress", { step: i });
    const last = add("assistant", { message: { content: "two" } });
    const recent = await history();
    expect(recent.entries.map((e) => e.id)).toEqual([last]);
    expect(recent.scanned).toBe(1000);
    const empty = await history({ before: cursor(recent.older) });
    expect(empty.entries).toEqual([]);
    expect(empty.older).toBeLessThan(cursor(recent.older));
    const past = await history({ before: cursor(empty.older) });
    expect(past.entries.map((e) => e.id)).toEqual([start]);
    expect(past.older).toBeNull();
    const forward = await history({ after: first.head });
    expect(forward.entries.map((e) => e.id)).toEqual([start]);
    const next = await history({ after: cursor(forward.newer) });
    expect(next.entries).toEqual([]);
    const tail = await history({ after: cursor(next.newer) });
    expect(tail.entries.map((e) => e.id)).toEqual([last]);
    expect(tail.newer).toBeNull();
    expect(tail.head).toBe(last);
  });

  test("literal search includes Unicode, tool blocks and visible text, with exact usage", async () => {
    const q = "café [x].*{}$%_";
    add("user", { content: q });
    add("assistant", { message: { content: "unrelated" }, extra: q });
    add("assistant", { isMeta: true, content: q });
    const target = add("assistant", {
      message: {
        model: "example",
        usage: { input_tokens: 15, output_tokens: 6 },
        content: [
          { type: "text", text: "CAFE\u0301 [x].*{}$%_" },
          { type: "tool_use", name: "Read" },
          { type: "thinking", thinking: "excluded" },
        ],
      },
    });
    add("assistant", { content: q }, "transcript", "other");
    const result = await history({ q, role: "assistant" });
    expect(result.entries).toEqual([
      {
        id: target,
        source: "transcript",
        timestamp: new Date(1).toISOString(),
        type: "assistant",
        role: "assistant",
        text: "CAFÉ [x].*{}$%_\n[Tool: Read]",
        tokens: { prompt: 15, completion: 6 },
        model: "example",
        clippedStart: false,
        clippedEnd: false,
      },
    ]);
    expect((await history({ q: "excluded" })).entries).toHaveLength(0);
  });

  test("says who wrote each row: the person, the assistant, a tool or the system", async () => {
    const text = (content: string) => ({ message: { content } });
    const rows: [string, Record<string, unknown>, string | undefined][] = [
      ["user", text("Fix the test"), "user"],
      ["assistant", text("Done"), "assistant"],
      [
        "user",
        { message: { content: [{ type: "tool_result", tool_use_id: "a", content: "42 files" }] } },
        "tool",
      ],
      ["user", { ...text("Summary"), isCompactSummary: true }, "system"],
      ["user", { ...text("A task ended"), origin: { kind: "task-notification" } }, "system"],
      ["user", text("[Request interrupted by user]"), "system"],
      ["user", text("<command-name>/model</command-name><command-args>x</command-args>"), "user"],
      ["user", text("<local-command-stdout>Set</local-command-stdout>"), "tool"],
      ["user", text("<local-command-caveat>Ignore</local-command-caveat>"), undefined],
      [
        "attachment",
        { attachment: { type: "queued_command", commandMode: "prompt", prompt: "Also the docs" } },
        "user",
      ],
      ["attachment", { attachment: { type: "file", content: "queued_command" } }, undefined],
    ];
    for (const [type, payload] of rows) add(type, payload);
    const { entries } = await history();
    expect(entries.map((entry) => entry.role).reverse()).toEqual(
      rows.flatMap(([, , role]) => role ?? [])
    );
    const person = await history({ role: "user" });
    expect(person.entries.map((entry) => entry.text)).toEqual([
      "Also the docs",
      "/model x",
      "Fix the test",
    ]);
  });

  test("a reply in several rows shows its tokens once", async () => {
    const usage = { input_tokens: 3, cache_read_input_tokens: 900, output_tokens: 40 };
    const reply = (content: unknown) => {
      const eventId = add("assistant", { message: { id: "msg_1", usage, content } });
      const tokens = { promptTokens: 3, completionTokens: 40, totalTokens: 943 };
      db.insertTokenUsage({
        sessionId: "saved",
        eventId,
        model: "m",
        messageId: "msg_1",
        ...tokens,
      });
    };
    reply("I will look.");
    reply([{ type: "tool_use", name: "Bash", input: { command: "ls src" } }]);
    const { entries } = await history();
    expect(entries.map((entry) => [entry.text, entry.tokens])).toEqual([
      ["[Tool: Bash] ls src", { prompt: 3, completion: 40, cached: 900 }],
      ["I will look.", undefined],
    ]);
  });

  test("a search ignores accents and case, and finds quotes, backslashes and line breaks", async () => {
    const id = add("user", { content: 'El CAMIO\u0301N "rojo"\nestá en C:\\tmp' });
    for (const q of ['camion "rojo" esta', "camión", "ESTÁ EN c:\\tmp"])
      for (const view of ["logs", "events"] as const)
        expect((await history({ view, q })).entries.map((e) => e.id)).toEqual([id]);
    expect((await history({ q: "camión" })).entries[0].text).toContain("CAMIÓN");
    expect((await history({ q: "camiones" })).entries).toEqual([]);
  });

  test("events match type or raw content with a source filter and cannot cross sessions", async () => {
    add("user", { content: "path" });
    const hook = add("PermissionRequest", { path: "file.txt" }, "hook");
    const hidden = add("Stop", { path: "file.txt" }, "hook", "other");
    for (const q of ["permissionrequest", "file.txt"]) {
      const result = await history({ view: "events", source: "hook", q });
      expect(result.entries.map((e) => e.id)).toEqual([hook]);
      expect(result.entries[0].text).toBe('{"path":"file.txt"}');
    }
    expect((await post({ view: "events", around: hidden })).status).toBe(404);
    expect((await post({ view: "logs", around: hook })).status).toBe(404);
  });

  test("opens context and traverses both edges exactly once even with equal timestamps", async () => {
    const ids = Array.from({ length: 11 }, (_, i) => add("user", { content: String(i) }));
    const page = await history({ around: ids[5], limit: 5 });
    expect(page.entries.map((e) => e.id)).toEqual(ids.slice(3, 8).reverse());
    expect(page.older).toBe(ids[3]);
    expect(page.newer).toBe(ids[7]);
    const older = await history({ before: cursor(page.older) });
    const newer = await history({ after: cursor(page.newer) });
    expect([...newer.entries, ...page.entries, ...older.entries].map((e) => e.id)).toEqual(
      [...ids].reverse()
    );
    expect(older.older).toBeNull();
    expect(newer.newer).toBeNull();
    const single = await history({ around: ids[5], limit: 1 });
    expect(single.entries).toHaveLength(1);
    expect(single.newer).toBe(ids[5]);
    expect(single.older).toBe(ids[5]);
  });

  test("finds a late match in a long row and clips on character boundaries", async () => {
    add("user", { content: `${"🐈".repeat(5000)} saved ${"🐈".repeat(5000)}` });
    const [entry] = (await history({ q: "saved" })).entries;
    expect(entry.text).toContain("saved");
    expect(entry.clippedStart && entry.clippedEnd).toBe(true);
    expect(entry.text.length).toBeLessThanOrEqual(8192);
    expect(entry.text.isWellFormed()).toBe(true);
  });

  test("a malformed transcript row cannot hide the next valid message", async () => {
    const valid = add("user", { content: "saved" });
    const broken = add("assistant", {});
    db.db.query("UPDATE events SET payload_json=? WHERE id=?").run("{", broken);
    expect((await history()).entries.map((e) => e.id)).toEqual([valid]);
    expect((await history({ view: "events", around: broken })).entries[0].text).toBe("{");
    const response = await fetch(
      "http://localhost/sessions/saved/events?source=transcript&order=desc",
      { unix: socket }
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      events: [
        { id: broken, payload: {} },
        { id: valid, payload: { content: "saved" } },
      ],
      hasMore: false,
    });
  });

  test("a large context row leaves both neighbors reachable without scanning either", async () => {
    const older = add("user", { content: "Earlier" });
    const id = add("assistant", { content: "ab".repeat(2 * 1024 * 1024) });
    const newer = add("user", { content: "Later" });
    const page = await history({ around: id });
    expect(page.scanned).toBe(1);
    expect(page.entries[0]).toMatchObject({ id, clippedEnd: true });
    expect(page.older).toBe(id);
    expect(page.newer).toBe(id);
    expect((await history({ before: id })).entries[0].id).toBe(older);
    expect((await history({ after: id })).entries[0].id).toBe(newer);
  });

  test("events come in bounded pages, with bad filters and unknown sessions refused", async () => {
    const get = (query: string, id = "saved") =>
      fetch(`http://localhost/sessions/${id}/events?${query}`, { unix: socket });
    for (let i = 0; i < 501; i++) add("Stop", { step: i }, "hook");
    const page = async (query: string) => {
      const res = await get(query);
      expect(res.status).toBe(200);
      return (await res.json()) as { events: { id: number }[]; hasMore: boolean };
    };
    for (const query of ["", "limit=9999"]) {
      const { events, hasMore } = await page(query);
      expect([events.length, hasMore]).toEqual([500, true]);
    }
    const large = [1, 2, 3].map(() => add("user", { content: "a".repeat(700_000) }));
    const first = await page("source=transcript");
    expect(first).toMatchObject({ events: [{ id: large[0] }, { id: large[1] }], hasMore: true });
    const rest = await page(`source=transcript&since=${large[1]}`);
    expect(rest).toMatchObject({ events: [{ id: large[2] }], hasMore: false });
    for (const query of ["limit=0", "limit=abc", "limit=-5", "since=1.5", "before=x"])
      expect((await get(query)).status).toBe(400);
    for (const query of ["source=transcripts", "order=newest"])
      expect((await get(query)).status).toBe(400);
    expect((await get("", "missing")).status).toBe(404);
  });

  test("shows when a message was said, not when the line was read", async () => {
    const said = "2026-01-02T03:04:05.000Z";
    add("user", { timestamp: said, content: "Good morning" });
    add("user", { timestamp: "2999-01-01T00:00:00Z", content: "Wrong clock" });
    const read = new Date(1).toISOString();
    const res = await fetch("http://localhost/sessions/saved/events", { unix: socket });
    const { events } = (await res.json()) as { events: { timestamp: string }[] };
    expect(events.map((event) => event.timestamp)).toEqual([said, read]);
    for (const view of ["logs", "events"] as const)
      expect((await history({ view })).entries.map((e) => e.timestamp)).toEqual([read, said]);
  });

  test("validates cursors, view and filters without echoing request data", async () => {
    for (const body of [
      "bad JSON",
      [],
      null,
      {},
      { view: "other" },
      { view: "events", role: "user" },
      { view: "logs", source: "hook" },
      { view: "events", source: "debug" },
      { view: "logs", role: "self" },
      { view: "logs", before: 0 },
      { view: "logs", before: 4, after: 2 },
      { view: "logs", around: 4, q: "private text" },
      { view: "logs", after: null },
      { view: "logs", after: "0" },
      { view: "events", limit: 0 },
      { view: "logs", limit: 51 },
      { view: "logs", limit: 4.3 },
      { view: "logs", q: "x".repeat(257) },
      { view: "events", value: "private text" },
    ]) {
      const res = await post(body);
      expect(res.status).toBe(400);
      expect(await res.text()).not.toContain("private text");
    }
    expect((await post({ view: "logs" }, "missing")).status).toBe(404);
    expect((await post({ view: "events" }, "codex")).status).toBe(422);
  });
});
