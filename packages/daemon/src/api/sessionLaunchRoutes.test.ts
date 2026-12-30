import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventBus } from "@codepiper/core";
import { isLaunchId, LAUNCH_HEADER, type SessionLaunch } from "@codepiper/core/src/sessionLaunch";
import { AuthService, hashToken } from "../auth/authService";
import { Database } from "../db/db";
import type { CreateSessionOptions } from "../sessions/sessionManager";
import { handleCreateSession, type RouteContext } from "./routes";
import { createServer, type DaemonServer } from "./server";
import { handleGetSessionLaunch } from "./sessionLaunchRoutes";

const launchId = "cf61cfe6-cebf-4eeb-8761-1cc8f819b50f";

describe("single session launch recovery", () => {
  let db: Database;
  let dir: string;
  let ctx: RouteContext;
  let calls: CreateSessionOptions[];
  let start: (options: CreateSessionOptions) => Promise<unknown>;
  let server: DaemonServer | undefined;
  let hadHookSecret: boolean;

  function post(id?: string, body: Record<string, unknown> = {}) {
    return handleCreateSession(
      new Request("http://localhost/sessions", {
        method: "POST",
        headers: id === undefined ? undefined : { [LAUNCH_HEADER]: id },
        body: JSON.stringify({ provider: "codex", cwd: dir, ...body }),
      }),
      ctx
    );
  }
  function lookup(id: string) {
    return handleGetSessionLaunch(new Request(`http://localhost/session-launches/${id}`), ctx, id);
  }
  async function expectRecorded(launch: SessionLaunch) {
    const response = await lookup(launch.launchId);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ launch });
    const retry = await post(launch.launchId, { provider: "claude-code", envSetIds: ["removed"] });
    expect(retry.status).toBe(409);
    expect(retry.headers.get("cache-control")).toBe("no-store");
    expect(await retry.json()).toEqual({ error: expect.any(String), launch });
  }
  async function register(options: CreateSessionOptions) {
    const id = options.sessionIdOverride ?? crypto.randomUUID();
    db.createSession({ id, provider: options.provider, cwd: dir, status: "RUNNING" });
    return db.getSession(id);
  }
  async function open() {
    db = new Database(join(dir, "test.sqlite"));
    await db.init();
    ctx = {
      db,
      sessionManager: {
        canStart: () => true,
        createSession(options: CreateSessionOptions) {
          calls.push(options);
          return start(options);
        },
      },
    } as unknown as RouteContext;
  }
  beforeEach(async () => {
    hadHookSecret = process.env.CODEPIPER_SECRET !== undefined;
    dir = mkdtempSync(join(tmpdir(), "cp-ref-"));
    calls = [];
    start = register;
    await open();
  });
  afterEach(async () => {
    if (server) await server.stop();
    else db.close();
    server = undefined;
    if (!hadHookSecret) delete process.env.CODEPIPER_SECRET;
    rmSync(dir, { recursive: true, force: true });
  });

  test("malformed references and rejected preflight never consume a reference", async () => {
    for (const bad of [
      "",
      launchId.toUpperCase(),
      launchId.replace("-4", "-3"),
      launchId.replace("-8", "-0"),
      "wrong",
    ]) {
      expect((await post(bad)).status).toBe(400);
      expect((await lookup(bad)).status).toBe(400);
    }
    expect((await post(launchId, { providerResume: { providerSessionId: "  " } })).status).toBe(
      400
    );
    expect((await post(launchId, { worktree: { branch: "missing-flag" } })).status).toBe(400);
    expect((await post(launchId, { envSetIds: ["missing"] })).status).toBe(404);
    expect((await post(launchId, { cwd: join(dir, "absent") })).status).toBe(422);
    ctx.sessionManager.canStart = () => false;
    expect((await post(launchId)).status).toBe(409);
    const missing = await lookup(launchId);
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toBe("no-store");
    expect(calls).toHaveLength(0);
    expect(db.query("SELECT * FROM session_launches")).toEqual([]);
    ctx.sessionManager.canStart = () => true;
    expect((await post(launchId)).status).toBe(201);
  });

  test("a concurrent retry cannot start a second fork, even if the first reply is lost", async () => {
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    start = async (options) => {
      entered.resolve();
      await gate.promise;
      return register(options);
    };
    const first = post(launchId, {
      providerResume: { providerSessionId: "  private-thread  ", mode: "fork" },
      sessionIdOverride: launchId,
      reuseExistingRecord: true,
      env: { TEST_TOKEN: "private-value" },
    });
    await Promise.race([entered.promise, first]);
    try {
      ctx.sessionManager.canStart = () => false;
      await expectRecorded({ launchId, state: "starting" });
      expect((await post(launchId)).status).toBe(409);
      expect(calls).toHaveLength(1);
    } finally {
      gate.resolve();
    }
    const result = await first;
    expect(result.status).toBe(201);
    const { sessionIdOverride: sessionId, providerResume, reuseExistingRecord } = calls[0];
    expect(isLaunchId(sessionId)).toBe(true);
    expect(sessionId).not.toBe(launchId);
    expect(reuseExistingRecord).toBeUndefined();
    expect(providerResume).toEqual({ providerSessionId: "private-thread", mode: "fork" });
    expect(await result.json()).toEqual({ session: expect.objectContaining({ id: sessionId }) });
    expect(db.query("SELECT * FROM session_launches")).toEqual([
      { launch_id: launchId, session_id: sessionId, failed: 0, updated_at: expect.any(Number) },
    ]);
    db.close();
    await open();
    if (!sessionId) throw new Error("Missing server session ID");
    await expectRecorded({ launchId, sessionId, state: "registered" });
    expect(calls).toHaveLength(1);
    db.deleteSession(sessionId);
    expect((await lookup(launchId)).status).toBe(404);
  });

  test("an unavailable reservation store prevents launch and leaves the reference free", async () => {
    db.db.exec(`CREATE TRIGGER refuse_launch BEFORE INSERT ON session_launches
      BEGIN SELECT RAISE(ABORT, 'private sqlite fault'); END`);
    const result = await post(launchId);
    expect(result.status).toBe(500);
    expect(await result.text()).not.toContain("private");
    expect(calls).toHaveLength(0);
    expect((await lookup(launchId)).status).toBe(404);
    db.db.exec("DROP TRIGGER refuse_launch");
    expect((await post(launchId)).status).toBe(201);
  });

  test("a failed provider resume and a process exit before registration survive restart without payloads", async () => {
    start = async () => {
      throw new Error("private provider diagnostic");
    };
    const failed = await post(launchId, {
      providerResume: { providerSessionId: "private-thread", mode: "resume" },
      args: ["private-prompt"],
      env: { TEST_TOKEN: "private-token" },
    });
    expect(failed.status).toBe(500);
    expect(await failed.text()).not.toContain("private");
    expect(calls[0].providerResume?.mode).toBe("resume");
    expect(db.query("SELECT * FROM session_launches")).toEqual([
      {
        launch_id: launchId,
        session_id: calls[0].sessionIdOverride,
        failed: 1,
        updated_at: expect.any(Number),
      },
    ]);
    const interrupted = crypto.randomUUID();
    db.sessionLaunches.reserve(interrupted, crypto.randomUUID());
    db.close();
    await open();
    await expectRecorded({ launchId, state: "failed" });
    await expectRecorded({ launchId: interrupted, state: "interrupted" });
    expect(calls).toHaveLength(1);
  });

  test("registration wins over a later exception and no-header launches retain the original contract", async () => {
    const sessionId = crypto.randomUUID();
    start = async (options) => {
      await register(options);
      throw new Error("late notification fault");
    };
    expect((await post(launchId)).status).toBe(500);
    const registeredId = calls[0].sessionIdOverride;
    if (!registeredId) throw new Error("Missing server session ID");
    await expectRecorded({ launchId, sessionId: registeredId, state: "registered" });
    start = register;
    const legacy = await post(undefined, { launchId: sessionId, sessionIdOverride: sessionId });
    expect(legacy.status).toBe(201);
    expect(calls[1].sessionIdOverride).toBeUndefined();
    expect((await lookup(sessionId)).status).toBe(404);
    expect(db.query("SELECT * FROM session_launches")).toHaveLength(1);
  });

  test("the HTTP lookup requires authentication and the Unix socket reads the same launch", async () => {
    const socket = join(dir, "api.sock");
    const token = randomBytes(32).toString("hex");
    db.createAuthSession(hashToken(token), null, null, Date.now() + 60_000);
    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const httpPort = probe.port;
    await probe.stop(true);
    server = await createServer(socket, ctx.sessionManager, db, new EventBus(), {
      authService: new AuthService(db, randomBytes(32)),
      httpPort,
      webDir: join(dir, "dashboard"),
      pushNotifierOptions: { enabled: false },
    });
    const root = `http://127.0.0.1:${server.httpPort}/api`;
    const path = `/session-launches/${launchId}`;
    const headers = { Authorization: `Bearer ${token}` };
    expect((await fetch(root + path)).status).toBe(401);
    const created = await fetch(`${root}/sessions`, {
      method: "POST",
      headers: { ...headers, [LAUNCH_HEADER]: launchId, "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "codex", cwd: dir }),
    });
    expect(created.status).toBe(201);
    const launch = { launchId, state: "registered", sessionId: calls[0].sessionIdOverride };
    const http = await fetch(root + path, { headers });
    expect(http.status).toBe(200);
    expect(http.headers.get("cache-control")).toBe("no-store");
    expect(await http.json()).toEqual({ launch });
    const local = await fetch(`http://localhost${path}`, { unix: socket });
    expect(await local.json()).toEqual({ launch });
    expect((await fetch(root + path, { headers, method: "POST" })).status).toBe(405);
    expect((await fetch(`${root}/git/retained-worktrees`, { method: "POST" })).status).toBe(401);
    expect(
      (await fetch(`${root}/git/retained-worktrees`, { headers, method: "POST", body: "{}" }))
        .status
    ).toBe(400);
    expect((await fetch(`${root}/git/retained-worktrees`, { headers })).status).toBe(405);
    expect(
      (await fetch(`${root}/git/retained-worktrees/extra`, { headers, method: "POST" })).status
    ).toBe(404);
  });
});
