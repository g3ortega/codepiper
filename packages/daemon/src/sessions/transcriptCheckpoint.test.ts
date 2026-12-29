import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventBus } from "@codepiper/core";
import { Database } from "../db/db";
import { reconcileStartupHistory } from "../maintenance";
import { SessionManager } from "./sessionManager";
import type { TmuxSession } from "./tmuxSession";
import { TranscriptTailer } from "./transcriptTailer";

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "checkpoint-"));
  path = join(dir, "events.jsonl");
});

afterEach(() => {
  rmSync(dir, { force: true, recursive: true });
});

const first = '{"type":"one"}\n';
const last = '{"type":"three"}\n';
const middle = Buffer.from('{"type":"two","text":"café ☕ 🚀"}\r\n');

test("all interruption points, including partial UTF-8 and CRLF, replay once", async () => {
  for (let cut = 0; cut <= middle.length; ++cut) {
    const seen: string[] = [];
    let accepted = 0;
    writeFileSync(path, first);
    appendFileSync(path, middle.subarray(0, cut));
    const reader = (initialOffset: number) =>
      new TranscriptTailer({
        sessionId: "cuts",
        transcriptPath: path,
        initialOffset,
        onBatch: (lines, offset) => {
          seen.push(...lines);
          accepted = offset;
        },
      });
    const initial = reader(0);
    await initial.start();
    await initial.stop();
    const checkpoint = Buffer.byteLength(first) + (cut === middle.length ? cut : 0);
    expect(accepted).toBe(checkpoint);
    appendFileSync(path, middle.subarray(cut));
    appendFileSync(path, last);
    const resumed = reader(checkpoint);
    await resumed.start();
    await resumed.stop();
    expect(seen).toEqual([first.trimEnd(), middle.toString().slice(0, -1), last.trimEnd()]);
    expect(accepted).toBe(Buffer.byteLength(first + last) + middle.length);
  }
});

test("an old checkpoint inside a long record is repaired at the preceding LF", async () => {
  const line = "界".repeat(80_000);
  writeFileSync(path, `${first + line}\n${last}`);
  const seen: string[] = [];
  const repaired: number[] = [];
  const reader = new TranscriptTailer({
    sessionId: "legacy",
    transcriptPath: path,
    initialOffset: Buffer.byteLength(first) + 220_001,
    onBatch: (lines) => seen.push(...lines),
    onReset: (offset) => repaired.push(offset),
  });
  await reader.start();
  await reader.stop();
  expect(repaired).toEqual([Buffer.byteLength(first)]);
  expect(seen).toEqual([line, last.trimEnd()]);
});

test("UTF-8 split across two writes survives a live read and a larger replacement", async () => {
  const cut = middle.indexOf("🚀") + 1;
  writeFileSync(path, middle.subarray(0, cut));
  const seen: string[] = [];
  let accepted = 0;
  const reader = new TranscriptTailer({
    sessionId: "rotation",
    transcriptPath: path,
    initialOffset: 0,
    onBatch: (lines, offset) => {
      seen.push(...lines);
      accepted = offset;
    },
  });
  try {
    await reader.start();
    expect(seen).toEqual([]);
    appendFileSync(path, middle.subarray(cut));
    await waitUntil(() => seen.length === 1);
    const replacement = join(dir, "new");
    writeFileSync(replacement, first + last + first);
    renameSync(replacement, path);
    await waitUntil(() => seen.length === 4);
    expect(seen).toEqual([
      middle.toString().slice(0, -1),
      first.trimEnd(),
      last.trimEnd(),
      first.trimEnd(),
    ]);
    expect(accepted).toBe(Buffer.byteLength(first + last + first));
  } finally {
    await reader.stop();
  }
});

async function waitUntil(condition: () => boolean) {
  const limit = Date.now() + 2500;
  while (!condition() && Date.now() < limit) await Bun.sleep(15);
  expect(condition()).toBe(true);
}

test("a rejected batch is retried from the last accepted line", async () => {
  const events: string[] = [];
  let attempts = 0;
  const reader = new TranscriptTailer({
    sessionId: "batch",
    transcriptPath: path,
    initialOffset: 0,
    onBatch(lines) {
      if (lines.some((line) => line.includes("two")) && attempts++ === 0)
        throw new Error("Try again");
      events.push(...lines.map((line) => JSON.parse(line).type));
    },
  });
  writeFileSync(path, first);
  try {
    await reader.start();
    appendFileSync(path, middle.toString() + last);
    await waitUntil(() => events.length === 3);
    expect(events).toEqual(["one", "two", "three"]);
    expect(attempts).toBe(2);
  } finally {
    await reader.stop();
  }
});

const usage = `${JSON.stringify({
  type: "assistant",
  message: {
    model: "fixture",
    usage: { input_tokens: 4, output_tokens: 5, cache_read_input_tokens: 2 },
  },
})}\n`;

async function fixture(create: boolean, beforeExit?: () => void) {
  const db = new Database(join(dir, "checkpoint.sqlite"));
  await db.init();
  const bus = new EventBus();
  const manager = new SessionManager(db, bus);
  const session = { id: "test", provider: "claude-code", status: "RUNNING", cwd: dir } as const;
  if (create) db.createSession(session);
  manager.registerSession({ ...session, createdAt: new Date(), updatedAt: new Date() }, {
    pid: 1,
    closed: false,
    write() {},
    async kill() {
      beforeExit?.();
    },
  } as unknown as TmuxSession);
  return {
    db,
    bus,
    manager,
    events: () =>
      db.getEventsBySessionId(session.id, { source: "transcript" }).map((event) => event.type),
    usage: () =>
      db.db
        .query<{ id: number; total_tokens: number }, []>("SELECT * FROM token_usage ORDER BY id")
        .all(),
    offset: () => db.getTranscriptOffset(session.id, path).byteOffset,
    start: () => manager.setTranscriptPath(session.id, path),
    async close() {
      await manager.stopTranscriptTailer(session.id);
      db.close();
    },
  };
}

test("live ingestion and recovery agree on malformed counters and the event timestamp", async () => {
  const sample = {
    type: "assistant",
    message: {
      model: 17,
      usage: {
        input_tokens: "6",
        output_tokens: 8,
        cache_creation_input_tokens: -1,
        cache_read_input_tokens: 2,
      },
    },
  };
  writeFileSync(path, `${JSON.stringify(sample)}\n`);
  const f = await fixture(true);
  try {
    await f.start();
    const [live] = f.usage();
    if (!live) throw new Error("Expected a token usage record");
    expect(live).toMatchObject({
      prompt_tokens: 0,
      completion_tokens: 8,
      model: "unknown",
      total_tokens: 10,
    });
    f.db.db.run("DELETE FROM token_usage WHERE id = ?", [live.id]);
    expect(reconcileStartupHistory(f.db, 0, []).backfilled).toBe(1);
    const [rebuilt] = f.usage();
    expect(rebuilt).toEqual({ ...live, id: rebuilt?.id });
  } finally {
    await f.close();
  }
});

test("event, usage and offset commit together before the first notification", async () => {
  const partial = last.slice(0, 4);
  const bytes = first + usage;
  writeFileSync(path, bytes + partial);
  const f = await fixture(true);
  const observed: number[] = [];
  f.bus.on("session:event", () => observed.push(f.offset()));
  try {
    await Promise.all([f.start(), f.start()]);
    expect(f.events()).toEqual(["one", "assistant"]);
    expect(observed).toEqual([Buffer.byteLength(bytes), Buffer.byteLength(bytes)]);
    expect(f.usage().map((row) => row.total_tokens)).toEqual([11]);
  } finally {
    await f.close();
  }
  appendFileSync(path, last.slice(partial.length));
  const reopened = await fixture(false);
  try {
    await reopened.start();
    expect(reopened.events()).toEqual(["one", "assistant", "three"]);
    expect(reopened.usage()).toHaveLength(1);
    expect(reopened.offset()).toBe(Buffer.byteLength(bytes + last));
  } finally {
    await reopened.close();
  }
});

for (const table of ["token_usage", "transcript_offsets"] as const) {
  test(`an interrupted ${table} write rolls back raw events and emits nothing before retry`, async () => {
    writeFileSync(path, first + usage + last);
    const f = await fixture(true);
    const seen: string[] = [];
    f.bus.on("session:event", (event) => seen.push(event.type));
    try {
      f.db.db.exec(`CREATE TEMP TRIGGER reject_fixture BEFORE INSERT ON ${table}
        BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END`);
      await f.start();
      expect(f.events()).toEqual([]);
      expect(f.offset()).toBe(0);
      expect(f.usage()).toHaveLength(0);
      expect(seen).toEqual([]);
      f.db.db.exec("DROP TRIGGER reject_fixture");
      await waitUntil(() => seen.length === 3);
      expect(seen).toEqual(["one", "assistant", "three"]);
      expect(f.events()).toEqual(seen);
      expect(f.usage()).toHaveLength(1);
      expect(f.offset()).toBe(Buffer.byteLength(first + usage + last));
    } finally {
      await f.close();
    }
  });
}

test("a malformed line does not block later complete records", async () => {
  const bytes = `${first}null\n{incomplete}\n${last}`;
  writeFileSync(path, bytes);
  const f = await fixture(true);
  try {
    await f.start();
    expect(f.events()).toEqual(["one", "three"]);
    expect(f.offset()).toBe(Buffer.byteLength(bytes));
  } finally {
    await f.close();
  }
});

for (const failure of ["before", "after"]) {
  test(`a separate process exiting ${failure} the SQLite commit replays exactly one usage row`, async () => {
    const init = await fixture(true);
    await init.close();
    writeFileSync(path, first + usage);
    const child = Bun.spawn(
      [
        process.execPath,
        join(import.meta.dir, "../../../../test/transcriptCrash.fixture.ts"),
        dir,
        failure,
      ],
      { stdin: "ignore", stdout: "ignore", stderr: "inherit" }
    );
    expect(await child.exited).toBe(failure === "before" ? 91 : 92);
    appendFileSync(path, last);
    const f = await fixture(false);
    try {
      expect(f.events()).toEqual(failure === "before" ? [] : ["one", "assistant"]);
      expect(f.offset()).toBe(failure === "before" ? 0 : Buffer.byteLength(first + usage));
      await f.start();
      expect(f.events()).toEqual(["one", "assistant", "three"]);
      expect(f.usage().map((row) => row.total_tokens)).toEqual([11]);
      expect(f.offset()).toBe(Buffer.byteLength(first + usage + last));
    } finally {
      await f.close();
    }
  });
}

for (const stop of ["stopSession", "killSession", "stopAll"] as const) {
  test(`${stop} drains the writer's final complete record before releasing the session`, async () => {
    writeFileSync(path, first);
    const f = await fixture(true, () => appendFileSync(path, usage + last.slice(0, 4)));
    try {
      await f.start();
      if (stop === "stopAll") await f.manager.stopAll();
      else await f.manager[stop]("test");
      expect(f.events()).toEqual(["one", "assistant"]);
      expect(f.offset()).toBe(Buffer.byteLength(first + usage));
      expect(f.usage().map((row) => row.total_tokens)).toEqual([11]);
      appendFileSync(path, last.slice(4));
      await Bun.sleep(150);
      expect(f.events()).toEqual(["one", "assistant"]);
    } finally {
      await f.close();
    }
  });
}

test("an immediate tailer stop commits the last line before a watcher can fire", async () => {
  writeFileSync(path, first);
  const f = await fixture(true);
  try {
    await f.start();
    appendFileSync(path, usage);
    await f.manager.stopTranscriptTailer("test");
    expect(f.events()).toEqual(["one", "assistant"]);
    expect(f.offset()).toBe(Buffer.byteLength(first + usage));
  } finally {
    await f.close();
  }
});

test("a rename retaining the full committed prefix does not charge for it twice", async () => {
  writeFileSync(path, `${first + usage}{"obsolete":`);
  const f = await fixture(true);
  try {
    await f.start();
    const newPath = join(dir, "transcript.tmp");
    writeFileSync(newPath, first + usage + last);
    renameSync(newPath, path);
    await waitUntil(() => f.events().includes("three"));
    expect(f.events()).toEqual(["one", "assistant", "three"]);
    expect(f.usage().map((row) => row.total_tokens)).toEqual([11]);
    expect(f.db.getTranscriptOffset("test", path).lastLineHash).toMatch(
      /^prefix-sha256-v1:[a-f0-9]{64}$/
    );
  } finally {
    await f.close();
  }
});

test("replacement while stopped compares all bytes, even if the last accepted line is identical", async () => {
  writeFileSync(path, first + last);
  const original = await fixture(true);
  try {
    await original.start();
  } finally {
    await original.close();
  }
  const newPath = join(dir, "replacement.tmp");
  const replacement = first.replace("one", "two") + last + usage;
  writeFileSync(newPath, replacement);
  renameSync(newPath, path);
  const reopened = await fixture(false);
  try {
    await reopened.start();
    expect(reopened.events()).toEqual(["one", "three", "two", "three", "assistant"]);
    expect(reopened.offset()).toBe(Buffer.byteLength(replacement));
    expect(reopened.usage()).toHaveLength(1);
  } finally {
    await reopened.close();
  }
});

test("an old offset without a digest is upgraded even with no new records", async () => {
  writeFileSync(path, first);
  const f = await fixture(true);
  try {
    f.db.updateTranscriptOffset("test", path, {
      byteOffset: Buffer.byteLength(first),
      lastLineHash: null,
    });
    await f.start();
    expect(f.events()).toEqual([]);
    expect(f.db.getTranscriptOffset("test", path).lastLineHash).toStartWith("prefix-sha256-v1:");
  } finally {
    await f.close();
  }
});

test("failure to load a new checkpoint leaves the previous reader and path intact", async () => {
  writeFileSync(path, first);
  const f = await fixture(true);
  try {
    await f.start();
    const original = f.db.getTranscriptOffset;
    f.db.getTranscriptOffset = () => {
      throw new Error("fixture unavailable");
    };
    await expect(f.manager.setTranscriptPath("test", join(dir, "other.jsonl"))).rejects.toThrow(
      "fixture unavailable"
    );
    f.db.getTranscriptOffset = original;
    appendFileSync(path, usage);
    await waitUntil(() => f.events().length === 2);
    expect(f.manager.getSession("test")?.transcriptPath).toBe(path);
    expect(f.offset()).toBe(Buffer.byteLength(first + usage));
  } finally {
    await f.close();
  }
});

test("repeated commit failures back off, report once, and resume without dropping rows", async () => {
  writeFileSync(path, first);
  let attempts = 0,
    reports = 0;
  let unavailable = true;
  const events: string[] = [];
  const reader = new TranscriptTailer({
    sessionId: "backoff",
    transcriptPath: path,
    initialOffset: 0,
    onBatch(lines) {
      attempts++;
      if (unavailable) throw new Error("store unavailable");
      events.push(...lines);
    },
    onError: () => reports++,
  });
  try {
    await reader.start();
    appendFileSync(path, last);
    await Bun.sleep(375);
    expect(attempts).toBeLessThanOrEqual(4);
    expect(reports).toBe(1);
    expect(events).toEqual([]);
    unavailable = false;
    await waitUntil(() => events.length === 2);
    expect(events).toEqual([first.trimEnd(), last.trimEnd()]);
  } finally {
    await reader.stop();
  }
});

test("resuming the same tailer validates a file rewritten in place while stopped", async () => {
  const seen: string[] = [];
  const reader = new TranscriptTailer({
    sessionId: "resumed",
    transcriptPath: path,
    initialOffset: 0,
    onBatch: (lines) => seen.push(...lines),
  });
  writeFileSync(path, first);
  await reader.start();
  await reader.stop();

  const second = first.replace("one", "two");
  writeFileSync(path, second + last);
  await reader.start();
  await reader.stop();
  expect(seen).toEqual([first.trimEnd(), second.trimEnd(), last.trimEnd()]);

  await reader.start();
  await reader.stop();
  expect(seen).toHaveLength(3);
});
