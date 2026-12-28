import { Database as Sqlite } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "./db";
import { previewRetention, SESSION_RETENTION_MS } from "./retention";

test("a read-only preview handles history created before keeps and never migrates it", async () => {
  const root = mkdtempSync(join(tmpdir(), "session-keeps-"));
  const file = join(root, "legacy.sqlite");
  try {
    const legacy = new Database(file);
    try {
      await legacy.init();
      legacy.createSession({
        id: "old",
        provider: "codex",
        status: "CRASHED",
        cwd: "/tmp",
        createdAt: new Date(1),
      });
      legacy.db.exec("DROP TABLE session_keeps");
    } finally {
      legacy.close();
    }
    function preview() {
      const db = new Sqlite(file, { readonly: true });
      try {
        return previewRetention(db, 2).sessions;
      } finally {
        db.close();
      }
    }
    expect(preview()).toBe(1);
    const upgrade = new Database(file);
    try {
      await upgrade.init();
      expect(upgrade.setSessionKept("old", true)).toBe(true);
      expect(upgrade.setSessionKept("old", true)).toBe(false);
      expect(upgrade.getSession("old")?.updatedAt.getTime()).toBe(1);
    } finally {
      upgrade.close();
    }
    expect(preview()).toBe(0);
    const restart = new Database(file);
    try {
      await restart.init();
      expect(restart.isSessionKept("old")).toBe(true);
      expect(restart.cleanupOldSessions(SESSION_RETENTION_MS)).toBe(0);
      expect(restart.setSessionKept("old", false)).toBe(true);
      expect(restart.getSession("old")?.updatedAt.getTime()).toBe(1);
      expect(restart.cleanupOldSessions(SESSION_RETENTION_MS)).toBe(1);
    } finally {
      restart.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
