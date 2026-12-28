import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventBus } from "@codepiper/core";
import { AuthService, hashToken } from "../auth/authService";
import { Database } from "../db/db";
import { createWorkflowDb } from "../db/workflowDb";
import { SESSION_RETENTION_MS, startSessionCleanup } from "../maintenance";
import { SessionManager } from "../sessions/sessionManager";
import { handleMetrics } from "./routes";
import { createServer, type DaemonServer } from "./server";

describe("daemon metrics and maintenance", () => {
  let dir: string;
  let socket: string;
  let db: Database;
  let sessionManager: SessionManager;
  let server: DaemonServer;
  let baseUrl: string;
  let auth: { Authorization: string };
  let originalHookSecret: string | undefined;

  beforeEach(async () => {
    originalHookSecret = process.env.CODEPIPER_SECRET;
    dir = mkdtempSync(join(tmpdir(), "cp-m-"));
    socket = join(dir, "m.sock");
    db = new Database(":memory:");
    await db.init();
    const bus = new EventBus();
    sessionManager = new SessionManager(db, bus);
    const token = randomBytes(32).toString("hex");
    db.createAuthSession(hashToken(token), null, null, Date.now() + 60_000);
    auth = { Authorization: `Bearer ${token}` };

    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const port = probe.port;
    await probe.stop(true);
    server = await createServer(socket, sessionManager, db, bus, {
      authService: new AuthService(db, randomBytes(32)),
      httpPort: port,
      webDir: dir,
      pushNotifierOptions: { enabled: false },
    });
    baseUrl = `http://127.0.0.1:${server.httpPort}`;
  });

  afterEach(async () => {
    await server?.stop();
    if (originalHookSecret === undefined) delete process.env.CODEPIPER_SECRET;
    rmSync(dir, { force: true, recursive: true });
  });

  test("Unix socket returns fixed Prometheus gauges without private or arbitrary labels", async () => {
    for (const id of ["private-one", "private-two", "private-three"]) {
      db.createSession({
        id,
        provider: "private-provider",
        cwd: "/private/path",
        status: "RUNNING",
        metadata: { ui: { customName: "private name" } },
      });
    }
    db.db.query("UPDATE sessions SET status = ? WHERE id = ?").run("private-status", "private-one");
    const workflow = createWorkflowDb(db);
    workflow.createWorkflow({ id: "w", name: "private workflow", definition: {} });
    workflow.createExecution({ id: "private-exec", workflowId: "w", status: "failed" });

    const response = await fetch("http://localhost/metrics", { unix: socket });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/plain; version=0.0.4; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const text = await response.text();
    expect(text.endsWith("\n")).toBe(true);
    expect(text).not.toContain("private");
    expect(text).not.toContain(auth.Authorization.slice(7));
    expect(text).toContain('codepiper_sessions{status="RUNNING"} 2\n');
    expect(text).toContain('codepiper_sessions{status="CRASHED"} 0\n');
    expect(text).toContain('codepiper_sessions{status="other"} 1\n');
    expect(text).toContain('codepiper_workflow_executions{status="failed"} 1\n');
    expect(text).toContain('codepiper_workflow_executions{status="pending"} 0\n');
    expect(text).toMatch(/^codepiper_process_uptime_seconds \d+(\.\d+)?$/m);
    expect(text).toMatch(/^codepiper_process_resident_memory_bytes [1-9]\d*$/m);
    const lines = text.trimEnd().split("\n");
    expect(lines.filter((line) => line.startsWith("# HELP "))).toHaveLength(4);
    expect(lines.filter((line) => line.startsWith("# TYPE "))).toHaveLength(4);
    const samples = lines.filter((line) => !line.startsWith("#"));
    expect(samples).toHaveLength(15);
    expect(new Set(samples.map((line) => line.split(" ")[0])).size).toBe(samples.length);
    expect(db.getSession("private-two")?.status).toBe("RUNNING");
  });

  test("HTTP requires existing session auth and reports fresh counts on each scrape", async () => {
    const url = `${baseUrl}/api/metrics`;
    const unauthenticated = await fetch(url);
    expect(unauthenticated.status).toBe(401);
    expect(await unauthenticated.text()).not.toContain("codepiper_sessions");
    const first = await fetch(url, { headers: auth });
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("text/plain; version=0.0.4; charset=utf-8");
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(await first.text()).toContain('codepiper_sessions{status="STOPPED"} 0\n');
    db.createSession({ id: "s", provider: "codex", status: "STOPPED", cwd: "/fixture" });
    const second = await fetch(url, { headers: auth });
    expect(await second.text()).toContain('codepiper_sessions{status="STOPPED"} 1\n');
    const post = await fetch(url, { method: "POST", headers: auth });
    expect(post.status).toBe(405);
  });

  test("a collection failure returns a generic error, never a partial scrape", async () => {
    const uninitialized = new Database(":memory:");
    try {
      const response = await handleMetrics(new Request("http://localhost/metrics"), {
        db: uninitialized,
      });
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: "Metrics unavailable" });
    } finally {
      uninitialized.close();
    }
  });

  test.each(["Unix socket", "HTTP", "disconnected HTTP"])(
    "skips cleanup during %s resume",
    async (transport) => {
      db.createSession({ id: "old", provider: "codex", status: "STOPPED", cwd: "/fixture" });
      db.db
        .query("UPDATE sessions SET updated_at = ? WHERE id = ?")
        .run(Date.now() - SESSION_RETENTION_MS - 1, "old");
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const finished = Promise.withResolvers<void>();
      const resume = spyOn(sessionManager, "resumeSession").mockImplementation(async (id) => {
        started.resolve();
        await release.promise;
        const session = db.getSession(id);
        finished.resolve();
        if (!session) throw new Error("Session was removed during resume");
        return session;
      });

      let tick!: () => void;
      const stop = startSessionCleanup(
        {
          db,
          sessionManager,
          hasPendingRequests: server.hasPendingRequests,
          intervalMinutes: "1",
          retentionMs: SESSION_RETENTION_MS,
        },
        (callback) => {
          tick = callback;
          return () => {};
        }
      );
      const controller = new AbortController();
      const request =
        transport === "Unix socket"
          ? fetch("http://localhost/sessions/old/resume", { unix: socket, method: "POST" })
          : fetch(`${baseUrl}/api/sessions/old/resume`, {
              headers: auth,
              method: "POST",
              signal: controller.signal,
            });
      try {
        await Promise.race([started.promise, request]);
        if (transport === "disconnected HTTP") {
          controller.abort();
          await expect(request).rejects.toThrow();
          await (await fetch(`${baseUrl}/api/metrics`, { headers: auth })).text();
        }
        expect(server.hasPendingRequests()).toBe(true);
        tick();
        expect(db.getSession("old")).toBeDefined();
        release.resolve();
        if (controller.signal.aborted) {
          await finished.promise;
          await Bun.sleep(0);
        } else {
          const response = await request;
          expect(response.status).toBe(200);
          await response.text();
        }
        expect(server.hasPendingRequests()).toBe(false);
        tick();
        expect(db.getSession("old")).toBeUndefined();
      } finally {
        release.resolve();
        if (resume.mock.calls.length > 0) await finished.promise;
        stop();
        resume.mockRestore();
      }
    }
  );

  test("an idle dashboard WebSocket does not keep the server busy", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.httpPort}/ws`, { headers: auth });
    try {
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error("Failed to open local test WebSocket"));
      });
      expect(ws.readyState).toBe(WebSocket.OPEN);
      expect(server.hasPendingRequests()).toBe(false);
    } finally {
      ws.close();
    }
  });
});
