import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(import.meta.dir, "../main.ts");
const schema = readFileSync(join(import.meta.dir, "../../../daemon/src/db/schema.sql"), "utf8");

describe("codepiper retention", () => {
  let home: string;
  let path: string;
  const secret = "private-history-example";
  const zero = {
    sessions: 0,
    events: 0,
    singleLaunches: 0,
    parallelSlots: 0,
  };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "cp-preview-"));
    path = join(home, `${secret} copy.sqlite`);
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  function run(args: string[], env: Record<string, string> = {}) {
    const result = Bun.spawnSync(
      [process.execPath, "--no-env-file", "--no-install", cli, "retention", ...args],
      {
        env: { HOME: home, CODEPIPER_SOCKET: join(home, "unused.sock"), ...env },
        cwd: home,
        timeout: 8000,
      }
    );
    const stdout = result.stdout.toString();
    const stderr = result.stderr.toString();
    expect(stdout + stderr).not.toContain(secret);
    expect(existsSync(join(home, "unused.sock"))).toBe(false);
    expect(existsSync(join(home, ".codepiper", "daemon.pid"))).toBe(false);
    return { code: result.exitCode, stdout, stderr };
  }

  function report(env: Record<string, string> = {}) {
    const { code, stdout } = run(["--json"], env);
    expect(code).toBe(0);
    return JSON.parse(stdout);
  }

  function seed(file: string, wal = false) {
    const db = new Database(file);
    db.exec(schema);
    if (wal) db.exec("PRAGMA journal_mode=WAL");
    db.run(
      "INSERT INTO sessions (id,provider,cwd,status,created_at,updated_at) VALUES (?, 'codex', ?, 'CRASHED', 1, ?)",
      [secret, home, Date.now() - 48 * 3_600_000]
    );
    db.run(
      "INSERT INTO events (session_id,ts,source,type,payload_json) VALUES (?,1,'hook','saved','{}')",
      [secret]
    );
    return db;
  }

  test("help, missing paths and in-memory runs never initialize a database", () => {
    expect(run(["--help"]).stdout).toContain("codepiper retention [--json]");
    expect(report()).toMatchObject({
      database: "missing",
      databaseSource: "default",
      totalSessions: 0,
      wouldRemove: zero,
    });
    expect(report({ CODEPIPER_DB_PATH: ":memory:" }).database).toBe("memory");
    expect(report({ CODEPIPER_DB_PATH: path }).database).toBe("missing");
    expect(existsSync(path)).toBe(false);
    expect(existsSync(join(home, ".codepiper"))).toBe(false);
  });

  test("counts an older schema without migrations and keeps private paths and contents out of reports", () => {
    const db = seed(path);
    db.exec("DROP TABLE session_launches; DROP TABLE parallel_slots");
    db.close();
    const before = readFileSync(path);
    const env = { CODEPIPER_DB_PATH: path };
    expect(run([], env).stdout).toContain("keep 1 saved session");
    expect(report(env)).toMatchObject({
      retentionHours: 0,
      policySource: "default",
      totalSessions: 1,
      wouldRemove: zero,
    });
    const day = { ...env, CODEPIPER_RETENTION_HOURS: "24" };
    const human = run([], day);
    expect(human.code).toBe(0);
    expect(human.stdout).toContain("remove 1 of 1");
    expect(human.stdout).not.toContain("interrupted workflows");
    expect(human.stdout).toContain("without CODEPIPER_RETENTION_HOURS");
    expect(report(day)).toMatchObject({
      database: "existing",
      databaseSource: "CODEPIPER_DB_PATH",
      retentionHours: 24,
      policySource: "environment",
      totalSessions: 1,
      protectedByWorkflow: 0,
      wouldRemove: { ...zero, sessions: 1, events: 1 },
    });
    for (const hours of ["0", "72", secret]) {
      const preview = report({ ...env, CODEPIPER_RETENTION_HOURS: hours });
      expect(preview.wouldRemove).toEqual(zero);
      expect(preview.policySource).toBe(hours === secret ? "invalid" : "environment");
    }
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  test("explains when a workflow protects an old session for only the first startup", () => {
    const db = seed(path);
    try {
      db.exec(`
        INSERT INTO workflows (id,name,definition_json,created_at,updated_at) VALUES ('w','build','{}',1,1);
        INSERT INTO workflow_executions (id,workflow_id,status,started_at) VALUES ('run','w','pending',1);
      `);
      db.run(
        "INSERT INTO workflow_steps (execution_id,step_name,session_id,status) VALUES ('run','first',?,'completed')",
        [secret]
      );
    } finally {
      db.close();
    }
    const env = { CODEPIPER_DB_PATH: path, CODEPIPER_RETENTION_HOURS: "24" };
    const { stdout, code } = run([], env);
    expect(code).toBe(0);
    expect(stdout).toContain("remove 0 of 1");
    expect(stdout).toContain("marks interrupted workflows as failed");
    expect(stdout).toContain("codepiper keep <session-id>");
    expect(report(env)).toMatchObject({ protectedByWorkflow: 1, wouldRemove: zero });
  });

  test("includes committed rows still in a WAL and ignores an uncommitted change", () => {
    mkdirSync(join(home, ".codepiper"));
    const file = join(home, ".codepiper", "codepiper.db");
    const db = seed(file, true);
    try {
      db.exec("BEGIN IMMEDIATE; UPDATE sessions SET status = 'RUNNING'");
      const day = { CODEPIPER_RETENTION_HOURS: "24" };
      expect(report(day).wouldRemove.sessions).toBe(1);
      db.exec("COMMIT");
      expect(report(day).wouldRemove.sessions).toBe(0);
    } finally {
      db.close();
    }
  });

  test("reads a restored copy that has no WAL files", () => {
    const original = join(home, "original.db");
    seed(original, true).close();
    copyFileSync(original, path);
    const env = { CODEPIPER_DB_PATH: path, CODEPIPER_RETENTION_HOURS: "24" };
    expect(report(env).wouldRemove.sessions).toBe(1);
    for (const end of ["-wal", "-shm"]) expect(existsSync(path + end)).toBe(false);
  });

  test("says when the history is in use instead of blaming the file", () => {
    const db = seed(path);
    try {
      db.exec("BEGIN EXCLUSIVE");
      const result = run([], { CODEPIPER_DB_PATH: path });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("history is in use");
      db.exec("COMMIT");
      expect(run([], { CODEPIPER_DB_PATH: path }).code).toBe(0);
    } finally {
      db.close();
    }
  }, 10_000);

  test("rejects an unreadable database or malformed arguments without presenting a zero estimate", () => {
    writeFileSync(path, secret);
    for (const args of [["--json"], ["--delete"], ["--json", secret], ["-s", "elsewhere"]]) {
      const result = run(args, { CODEPIPER_DB_PATH: path });
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("Error:");
    }
    expect(readFileSync(path, "utf8")).toBe(secret);
  });
});
