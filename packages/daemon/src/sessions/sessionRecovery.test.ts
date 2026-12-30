import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { EventBus } from "@codepiper/core";
import {
  handleGetSession,
  handleHealth,
  handleKillSession,
  handleListSessions,
  handleRecoverSession,
  handleResumeSession,
  handleStopSession,
  type RouteContext,
} from "../api/routes";
import { Database } from "../db/db";
import { SessionManager } from "./sessionManager";
import { reconcileSessions } from "./sessionRecovery";
import { TmuxSession } from "./tmuxSession";
import { hasTmuxSession, listTmuxSessionNames, TmuxUnavailableError } from "./tmuxSessionProbe";

const req = new Request("http://localhost/sessions");
const denied = "echo 'error connecting to /fixture/socket (Permission denied)' >&2; exit 1";
const listed = "echo codepiper-first; echo codepiper-second";
const missing = 'echo "can\'t find session: codepiper-first" >&2; exit 1';
const findPane =
  "list-panes -s -t =codepiper-first: -F #{pane_id} #{m:*env -i *,#{pane_start_command}}";
const metadata = { ui: { customName: "Check me" }, providerSession: { id: "conversation" } };
let db: Database;
let manager: SessionManager;
let ctx: RouteContext;
let replies: Record<string, string | string[]>;
let restore: () => void;
let calls: string[];

beforeEach(async () => {
  // Exercise real client exit codes and pipes without ever starting or contacting tmux.
  calls = [];
  replies = { "list-sessions": denied, "has-session": denied, "list-panes": denied };
  const fixtureSpawn = new Proxy(Bun.spawn, {
    apply(target, receiver, args) {
      const cmd = args[0];
      if (cmd[0] === "tmux") {
        calls.push(cmd.slice(1).join(" "));
        const reply = replies[cmd[1]];
        const script = Array.isArray(reply) ? reply.shift() : reply;
        if (!script) throw new Error("Executable unavailable");
        args[0] = ["/bin/sh", "-c", script];
      }
      return Reflect.apply(target, receiver, args);
    },
  });
  const spy = spyOn(Bun, "spawn").mockImplementation(fixtureSpawn);
  restore = () => spy.mockRestore();

  db = new Database(":memory:");
  await db.init();
  manager = new SessionManager(db, new EventBus());
  ctx = { db, sessionManager: manager } as RouteContext;
  const base = {
    provider: "claude-code",
    cwd: "/fixture",
    metadata,
    ptyCols: 92,
    ptyRows: 28,
  } as const;
  db.createSession({ ...base, id: "first", status: "NEEDS_PERMISSION" });
  db.createSession({ ...base, id: "second", status: "NEEDS_INPUT" });
});

afterEach(async () => {
  await manager.detachAll();
  db.close();
  restore();
});

test("an unreadable inventory preserves waiting sessions through startup, health and API access", async () => {
  const before = db.listSessions();
  replies["list-sessions"] = `echo codepiper-first; ${denied}`;
  expect(await reconcileSessions(db, manager)).toEqual({
    adopted: 0,
    stopped: 0,
    orphaned: new Set(),
  });
  expect(await (await handleHealth(req, ctx)).json()).toEqual({
    status: "ok",
    zombieSessionCount: 0,
    tmuxUnavailable: true,
  });
  const list = await (await handleListSessions(req, ctx)).json();
  expect(list.tmuxUnavailable).toBe(true);
  expect(list.sessions).toHaveLength(2);
  expect(calls).toEqual(Array(3).fill("list-sessions -F #{session_name}"));

  expect(await (await handleGetSession(req, ctx, "first")).json()).toMatchObject({
    session: { status: "NEEDS_PERMISSION", metadata },
    tmuxUnavailable: true,
  });
  for (const handler of [handleRecoverSession, handleResumeSession]) {
    const response = await handler(req, ctx, "first");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "Could not verify the tmux session. Check tmux access and try again.",
    });
  }
  expect(calls.slice(3)).toEqual([findPane, findPane, "has-session -t =codepiper-first"]);
  expect(db.listSessions()).toEqual(before);
});

test("a failed check after a good inventory can be retried without duplicate attachments", async () => {
  replies["list-sessions"] = listed;
  await reconcileSessions(db, manager);
  const list = await (await handleListSessions(req, ctx)).json();
  expect(list.tmuxUnavailable).toBe(true);
  expect(calls.filter((c) => c.startsWith("list-panes"))).toHaveLength(2);
  expect(db.getSession("first")?.status).toBe("NEEDS_PERMISSION");
  expect(db.getSession("second")?.status).toBe("NEEDS_INPUT");

  replies["set-option"] = "exit 0";
  replies["list-panes"] = "echo %0 1";
  replies["display-message"] = "echo 9876";
  const responses = await Promise.all([
    handleGetSession(req, ctx, "first"),
    handleRecoverSession(req, ctx, "first"),
  ]);
  for (const response of responses) {
    const data = await response.json();
    expect(data.tmuxUnavailable).toBeUndefined();
    expect(data.session).toMatchObject({
      status: "NEEDS_PERMISSION",
      metadata,
      ptyCols: 92,
      ptyRows: 28,
      pid: 9876,
    });
  }
  // Both requests shared one attachment.
  expect(calls.filter((c) => c === findPane)).toHaveLength(2);
});

test("clean no-server responses and a successful empty inventory confirm absence", async () => {
  for (const reply of [
    "echo 'error connecting to /fixture/socket (No such file or directory)' >&2; exit 1",
    "echo 'no server running on /fixture/socket' >&2; exit 1",
    "exit 0",
    "echo unrelated",
  ]) {
    replies["list-sessions"] = reply;
    expect(await listTmuxSessionNames()).toEqual(new Set());
  }
  replies["list-sessions"] = "echo 'no server running on /fixture/socket' >&2; exit 1";
  expect(await (await handleHealth(req, ctx)).json()).toEqual({
    status: "ok",
    zombieSessionCount: 2,
  });
  expect(db.getSession("first")?.status).toBe("NEEDS_PERMISSION");
  replies["list-panes"] = missing;
  expect(await (await handleGetSession(req, ctx, "first")).json()).toMatchObject({
    session: { status: "STOPPED", metadata },
  });
  await handleListSessions(req, ctx);
  expect(db.getSession("second")?.status).toBe("STOPPED");
  expect(await (await handleHealth(req, ctx)).json()).toEqual({
    status: "ok",
    zombieSessionCount: 0,
  });
});

test("a server exiting after the last kill is rechecked without assuming the pane is gone", async () => {
  const closing = "echo 'server exited unexpectedly' >&2; exit 1";
  replies["has-session"] = [closing, missing];
  expect(await hasTmuxSession("codepiper-first")).toBe(false);
  replies["has-session"] = [closing, "echo 'server is exiting' >&2; exit 1", "exit 0"];
  expect(await hasTmuxSession("codepiper-first")).toBe(true);
  expect(calls).toEqual(Array(5).fill("has-session -t =codepiper-first"));
  replies["list-sessions"] = [closing, listed];
  expect(await listTmuxSessionNames()).toEqual(new Set(["codepiper-first", "codepiper-second"]));
  replies["list-sessions"] = closing;
  expect(await listTmuxSessionNames()).toBeNull();
  expect(calls.slice(5)).toEqual(Array(5).fill("list-sessions -F #{session_name}"));
});

test("no current target after Stop needs a fresh answer before reopening", async () => {
  const closing = "echo 'no current target' >&2; exit 1";
  replies["has-session"] = [closing, missing];
  expect(await hasTmuxSession("codepiper-first")).toBe(false);
  replies["has-session"] = [closing, "exit 0"];
  expect(await hasTmuxSession("codepiper-first")).toBe(true);
  // With "exit-empty off" the server stays without a session, and gives this answer for good.
  replies["has-session"] = closing;
  expect(await hasTmuxSession("codepiper-first")).toBe(false);
  expect(calls).toEqual(Array(7).fill("has-session -t =codepiper-first"));
});

test("a pane that outlives the agent is named, so that a person can close it", async () => {
  replies["has-session"] = "exit 0";
  replies["list-panes"] = "echo %1 0";
  const close = "tmux kill-session -t '=codepiper-first'";
  await expect(manager.resumeSession("first")).rejects.toThrow(close);
  db.updateSession("first", { status: "STOPPED" });
  await expect(manager.deleteSession("first")).rejects.toThrow(close);
  replies["list-panes"] = "echo %0 1; echo %1 0";
  await expect(manager.deleteSession("first")).rejects.toThrow("Recover it");
});

test("a missing executable, a stalled probe or an unrelated target cannot prove absence", async () => {
  delete replies["list-sessions"];
  expect(await listTmuxSessionNames()).toBeNull();
  replies["list-sessions"] = "echo 'Permission denied' >&2";
  expect(await listTmuxSessionNames()).toBeNull();
  replies["list-sessions"] = "exec /bin/sleep 10";
  expect(await listTmuxSessionNames()).toBeNull();
  replies["has-session"] = missing;
  expect(await hasTmuxSession("codepiper-second")).toBeNull();
});

test("a record cannot be deleted while its terminal runs, cannot be checked or gets kept", async () => {
  db.updateSession("first", { status: "STOPPED" });
  replies["has-session"] = "exit 0";
  await expect(manager.deleteSession("first")).rejects.toThrow("still running");
  replies["has-session"] = "echo 'Permission denied' >&2; exit 1";
  await expect(manager.deleteSession("first")).rejects.toThrow("Could not verify");
  replies["has-session"] = missing;
  const overtaken = manager.deleteSession("first");
  db.setSessionKept("first", true);
  await expect(overtaken).rejects.toThrow("kept");
  db.setSessionKept("first", false);
  await manager.deleteSession("first");
  expect(db.getSession("first")).toBeUndefined();
  expect(db.getSession("second")).toBeDefined();
});

test("an older inventory cannot overwrite a newer status", () => {
  const before = db.getSession("first");
  if (!before) throw new Error("Missing fixture");
  db.updateSession("first", { status: "NEEDS_INPUT" });
  expect(manager.markMissingSessionStopped(before).status).toBe("NEEDS_INPUT");
  expect(db.getSession("first")?.status).toBe("NEEDS_INPUT");
});

function beginRecovery() {
  replies["set-option"] = "exit 0";
  replies["list-panes"] = "echo %0 1";
  replies["display-message"] = "echo 9876";
  return manager.adoptSession("first");
}

test("recovery preserves a new prompt, name and transcript received during the tmux probe", async () => {
  const tailer = spyOn(db, "getTranscriptOffset").mockImplementation(() => {
    throw new Error("Do not open a file in this test");
  });
  const pending = beginRecovery();
  const update = {
    status: "NEEDS_INPUT" as const,
    metadata: { ...metadata, ui: { customName: "Renamed during recovery" } },
    transcriptPath: "/fixture/new.jsonl",
  };
  db.updateSession("first", update);
  expect(await pending).toMatchObject(update);
  expect(manager.getSession("first")).toMatchObject(update);
  expect(db.getSession("first")).toMatchObject(update);
  expect(tailer).toHaveBeenCalledWith("first", update.transcriptPath);
  tailer.mockRestore();
});

test("a completed turn clears an old request for permission during recovery", async () => {
  const pending = beginRecovery();
  db.updateSession("first", { status: "RUNNING" });
  expect((await pending).status).toBe("RUNNING");
  expect(db.getSession("first")?.status).toBe("RUNNING");
});

test("explicit recovery can still attach a live terminal previously marked stopped", async () => {
  db.updateSession("first", { status: "STOPPED" });
  expect((await beginRecovery()).status).toBe("RUNNING");
  expect(db.getSession("first")?.status).toBe("RUNNING");
});

for (const change of ["stopped", "deleted", "unwritable"] as const) {
  test(`recovery detaches the probe if the record becomes ${change}`, async () => {
    const detach = spyOn(TmuxSession.prototype, "detach");
    try {
      const pending = beginRecovery();
      if (change === "stopped") {
        db.updateSession("first", { status: "STOPPED" });
        expect((await pending).status).toBe("STOPPED");
        expect(db.getSession("first")?.status).toBe("STOPPED");
      } else if (change === "deleted") {
        db.deleteSession("first");
        await expect(pending).rejects.toThrow(/not found/i);
        expect(db.getSession("first")).toBeUndefined();
      } else {
        db.db.exec(`CREATE TRIGGER refuse_recovery BEFORE UPDATE ON sessions
          BEGIN SELECT RAISE(ABORT, 'failed to update'); END`);
        await expect(pending).rejects.toThrow("failed to update");
        expect(db.getSession("first")?.status).toBe("NEEDS_PERMISSION");
      }
      expect(manager.getSession("first")).toBeUndefined();
      expect(detach).toHaveBeenCalledTimes(1);
      expect(calls.some((command) => command.startsWith("kill-session"))).toBe(false);
    } finally {
      detach.mockRestore();
    }
  });
}

test("a live watchdog closes only after a confirmed loss of this terminal", async () => {
  const session = new TmuxSession({
    sessionName: "codepiper-first",
    cwd: "/fixture",
    command: [],
    env: {},
  });
  const watchdog = session as unknown as { checkSessionAlive(): Promise<void> };
  await watchdog.checkSessionAlive();
  expect(session.closed).toBe(false);
  replies["has-session"] = missing;
  await watchdog.checkSessionAlive();
  expect(session.closed).toBe(true);
});

for (const [name, action] of [
  ["stop", handleStopSession],
  ["kill", handleKillSession],
] as const) {
  test(`${name} during an adoption outage cannot mark an unverified terminal stopped`, async () => {
    const before = db.getSession("first");
    expect((await action(req, ctx, "first")).status).toBe(503);
    expect(db.getSession("first")).toEqual(before);
    expect(calls).toEqual([findPane]);
    replies["list-panes"] = missing;
    expect((await action(req, ctx, "first")).status).toBe(200);
    expect(db.getSession("first")?.status).toBe("STOPPED");
    expect(calls.filter((call) => call.startsWith("kill-session"))).toHaveLength(0);
    expect((await action(req, ctx, "first")).status).toBe(200);
    expect((await action(req, ctx, "unknown")).status).toBe(404);
  });
}

test("failed termination keeps managed state through a concurrent request and a retry", async () => {
  const saved = db.getSession("first");
  if (!saved) throw new Error("Missing test session");
  let attempts = 0;
  manager.registerSession(saved, {
    closed: false,
    write: () => {},
    kill: async () => {
      attempts++;
      if (attempts === 1) throw new TmuxUnavailableError();
    },
  } as unknown as TmuxSession);
  const results = await Promise.all([
    handleStopSession(req, ctx, "first"),
    handleKillSession(req, ctx, "first"),
  ]);
  expect(results.map((result) => result.status)).toEqual([503, 503]);
  expect(attempts).toBe(1);
  expect(manager.getSession("first")?.status).toBe("NEEDS_PERMISSION");
  expect(db.getSession("first")).toEqual(saved);
  expect((await handleStopSession(req, ctx, "first")).status).toBe(200);
  expect(attempts).toBe(2);
  expect(db.getSession("first")?.status).toBe("STOPPED");
  expect(manager.getSession("first")).toBeUndefined();
});
