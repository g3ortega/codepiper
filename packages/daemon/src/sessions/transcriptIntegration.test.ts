import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventBus } from "@codepiper/core";
import { Database } from "../db/db";
import { SessionManager } from "./sessionManager";
import type { TmuxSession } from "./tmuxSession";

let dir: string;
let db: Database;
let bus: EventBus;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "transcript-"));
  db = new Database(":memory:");
  await db.init();
  bus = new EventBus();
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const pathOf = (id: string) => join(dir, `${id}.jsonl`);
const record = (type: string) => `${JSON.stringify({ type })}\n`;
const saved = (id: string) =>
  db.getEventsBySessionId(id, { source: "transcript" }).map((event) => event.type);

/** A new manager, as after a daemon restart. The process holds no terminal. */
async function attach(...ids: string[]) {
  const manager = new SessionManager(db, bus);
  for (const id of ids) {
    if (!db.getSession(id))
      db.createSession({ id, provider: "claude-code", cwd: dir, status: "RUNNING" });
    const session = db.getSession(id);
    if (!session) throw new Error("Missing test session");
    manager.registerSession(session, { closed: true } as TmuxSession);
    await manager.setTranscriptPath(id, pathOf(id));
  }
  return manager;
}

async function waitUntil(condition: () => boolean) {
  const limit = Date.now() + 2500;
  while (!condition() && Date.now() < limit) await Bun.sleep(15);
  expect(condition()).toBe(true);
}

test("stores and announces the events of a transcript that appears after the session", async () => {
  const seen: string[] = [];
  bus.on("session:event", (event) => seen.push(event.type));
  const manager = await attach("late");
  writeFileSync(pathOf("late"), record("user") + record("assistant"));
  await waitUntil(() => seen.length === 2);
  expect(seen).toEqual(["user", "assistant"]);
  expect(saved("late")).toEqual(seen);
  await manager.stopTranscriptTailer("late");
});

test("sessions read their own files at the same time, and a stopped one stays stopped", async () => {
  const ids = ["one", "two", "three"];
  for (const id of ids) writeFileSync(pathOf(id), "");
  const manager = await attach(...ids);
  await manager.stopTranscriptTailer("three");
  for (let i = 0; i < 50; i++) for (const id of ids) appendFileSync(pathOf(id), record(id));
  await waitUntil(() => saved("one").length === 50 && saved("two").length === 50);
  expect(new Set(saved("one"))).toEqual(new Set(["one"]));
  expect(new Set(saved("two"))).toEqual(new Set(["two"]));
  expect(saved("three")).toEqual([]);
  for (const id of ids) await manager.stopTranscriptTailer(id);
});

test("each restart adds what was written while stopped exactly once", async () => {
  const expected: string[] = [];
  for (let cycle = 0; cycle < 3; cycle++) {
    for (const part of ["a", "b"]) {
      expected.push(`${cycle}${part}`);
      appendFileSync(pathOf("test"), record(`${cycle}${part}`));
    }
    const manager = await attach("test");
    expect(saved("test")).toEqual(expected);
    await manager.stopTranscriptTailer("test");
  }
});
