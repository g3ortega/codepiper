import { Database as Sqlite } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "./db";

const session = {
  id: "first",
  provider: "codex",
  cwd: "/tmp/example",
  status: "STOPPED",
  metadata: { ui: { customName: "Old session" }, launch: { model: "sample" } },
} as const;

describe("session tag persistence", () => {
  let db: Database;

  beforeEach(async () => {
    db = new Database();
    await db.init();
    db.createSession(session);
    db.createSession({ ...session, id: "second" });
  });

  afterEach(() => db.close());

  test("an edit never replaces runtime data or extends retention", () => {
    const snapshot = db.getSession(session.id);
    expect(db.replaceSessionTags(session.id, ["Zed", " QA ", "qa"])).toEqual(["zed", "qa"]);
    expect(db.getSession(session.id)).toEqual(snapshot);
    db.updateSession(session.id, {
      metadata: { ui: { customName: "Changed" } },
      status: "RUNNING",
    });
    expect(db.listSessionTags().get(session.id)).toEqual(["zed", "qa"]);
    expect(db.replaceSessionTags("missing", [])).toBeUndefined();
    expect(db.replaceSessionTags("missing", ["orphan"])).toBeUndefined();
  });

  test("clearing and cascading deletes affect only the intended session", () => {
    const literal = "owner's 100%_test";
    db.replaceSessionTags(session.id, ["same", "other"]);
    db.replaceSessionTags("second", ["same", literal]);
    expect(db.replaceSessionTags(session.id, [])).toEqual([]);
    expect(db.listSessionTags()).toEqual(new Map([["second", ["same", literal]]]));
    db.deleteSession("second");
    expect(db.listSessionTags().size).toBe(0);
  });

  test("a rejected value or failed insert leaves the entire old set in place", () => {
    const original = ["old", "tags"];
    db.replaceSessionTags(session.id, original);
    expect(() => db.replaceSessionTags(session.id, ["good", ""])).toThrow();
    db.db.exec(`CREATE TEMP TRIGGER fail_second BEFORE INSERT ON session_tags
      WHEN NEW.position = 1 BEGIN SELECT RAISE(ABORT, 'test rollback'); END`);
    expect(() => db.replaceSessionTags(session.id, ["new", "labels"])).toThrow("test rollback");
    expect(db.listSessionTags().get(session.id)).toEqual(original);
  });
});

test("an old database gains tags on init, retains the existing session and reopens cleanly", async () => {
  const directory = mkdtempSync(join(tmpdir(), "session-tags-"));
  const path = join(directory, "legacy.db");
  const legacy = new Sqlite(path);
  try {
    legacy.exec(`CREATE TABLE sessions (
      id TEXT PRIMARY KEY, provider TEXT NOT NULL, cwd TEXT NOT NULL, status TEXT NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, pid INTEGER, pty_cols INTEGER,
      pty_rows INTEGER, transcript_path TEXT, metadata_json TEXT
    )`);
    legacy
      .query(
        "INSERT INTO sessions (id, provider, cwd, status, created_at, updated_at, metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?)"
      )
      .run(
        session.id,
        session.provider,
        session.cwd,
        session.status,
        11,
        12,
        JSON.stringify(session.metadata)
      );
    legacy.close();
    const upgraded = new Database(path);
    try {
      await upgraded.init();
      expect(upgraded.listSessionTags().size).toBe(0);
      expect(upgraded.getSession(session.id)).toMatchObject(session);
      upgraded.replaceSessionTags(session.id, ["Release", "April"]);
    } finally {
      upgraded.close();
    }
    const reopened = new Database(path);
    try {
      await reopened.init();
      expect(reopened.listSessionTags().get(session.id)).toEqual(["release", "april"]);
      expect(reopened.getSession(session.id)?.updatedAt.getTime()).toBe(12);
      expect(reopened.query("PRAGMA foreign_key_check")).toEqual([]);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
