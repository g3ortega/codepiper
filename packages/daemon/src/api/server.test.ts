import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { EventBus } from "@codepiper/core";
import { version } from "../../../../package.json";
import { Database } from "../db/db";
import { createWorkflowDb } from "../db/workflowDb";
import { SessionManager } from "../sessions/sessionManager";
import { chooseGzip } from "./dashboardAssets";
import { createServer, type DaemonServer, isPathWithinBaseDir } from "./server";

// createServer turns the dashboard off for port 0, so it needs a port that is free.
async function getAvailablePort(): Promise<number> {
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const { port } = probe;
  await probe.stop(true);
  return port;
}

/** Remembers these variables. Call the result to put them back. */
function keepEnv(...names: string[]) {
  const before = names.map((name) => [name, process.env[name]] as const);
  return () => {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

async function rawHttpGet(
  port: number,
  rawPath: string
): Promise<{ status: number; body: string }> {
  return await new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: "127.0.0.1", port }, () => {
      socket.write(
        `GET ${rawPath} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`
      );
    });

    let response = "";
    socket.setEncoding("utf8");

    socket.on("data", (chunk) => {
      response += chunk;
    });

    socket.on("error", reject);

    socket.on("end", () => {
      const [headers, ...bodyParts] = response.split("\r\n\r\n");
      const statusLine = headers.split("\r\n")[0] ?? "";
      const match = statusLine.match(/^HTTP\/\d\.\d\s+(\d+)/);
      if (!match) {
        reject(new Error(`Unable to parse HTTP status from response: ${statusLine}`));
        return;
      }

      resolve({
        status: Number.parseInt(match[1], 10),
        body: bodyParts.join("\r\n\r\n"),
      });
    });
  });
}

describe("DaemonServer", () => {
  setDefaultTimeout(20_000);

  let server: DaemonServer;
  let sessionManager: SessionManager;
  let socketPath: string;
  let tempDir: string;
  let db: Database;
  let eventBus: EventBus;
  let restorePath: () => void;

  beforeEach(
    async () => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "codepiper-test-"));
      socketPath = path.join(tempDir, "test.sock");

      // CI-safe stub so provider command resolution never depends on a real Claude install.
      const binDir = path.join(tempDir, "bin");
      fs.mkdirSync(binDir, { recursive: true });
      const stubScript =
        "#!/usr/bin/env sh\n# test stub: keep process alive\nwhile :; do sleep 3600; done\n";
      for (const binary of ["claude", "codex"]) {
        fs.writeFileSync(path.join(binDir, binary), stubScript, { mode: 0o755 });
      }
      restorePath = keepEnv("PATH");
      process.env.PATH = process.env.PATH ? `${binDir}:${process.env.PATH}` : binDir;

      db = new Database(":memory:");
      await db.init();
      eventBus = new EventBus();

      sessionManager = new SessionManager(db, eventBus);
    },
    { timeout: 20_000 }
  );

  afterEach(
    async () => {
      // Stop all sessions before closing server/DB to avoid "closed database" errors
      if (sessionManager) {
        await sessionManager.stopAll();
      }

      restorePath();

      if (server) {
        await server.stop();
      }
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
    { timeout: 20_000 }
  );

  /** The address of a page or an API route on the dashboard server. */
  const web = (route: string) => `http://127.0.0.1:${server.httpPort}${route}`;

  type Call = { method?: string; body?: unknown; transport?: "unix" | "http" };

  /** Calls the API over the Unix socket, or over the HTTP server of the dashboard. */
  function api(route: string, { method, body, transport = "unix" }: Call = {}) {
    const init: RequestInit = { method };
    if (body !== undefined) {
      init.headers = { "Content-Type": "application/json" };
      init.body = JSON.stringify(body);
    }
    return transport === "unix"
      ? fetch(`http://localhost${route}`, { ...init, unix: socketPath })
      : fetch(web(`/api${route}`), init);
  }

  async function createSession() {
    const response = await api("/sessions", {
      method: "POST",
      body: { provider: "claude-code", cwd: process.cwd() },
    });
    return (await response.json()).session;
  }

  /** Starts the server with a dashboard folder that holds an index page, and returns the folder. */
  async function startWeb() {
    const webDir = path.join(tempDir, "web");
    fs.mkdirSync(webDir);
    fs.writeFileSync(
      path.join(webDir, "index.html"),
      "<!doctype html><html><body>ok</body></html>"
    );
    server = await createServer(socketPath, sessionManager, db, eventBus, {
      webDir,
      httpPort: await getAvailablePort(),
    });
    return webDir;
  }

  describe("Path containment helper", () => {
    test("accepts files inside base directory", () => {
      expect(isPathWithinBaseDir("/tmp/web", "/tmp/web/index.html")).toBe(true);
      expect(isPathWithinBaseDir("/tmp/web", "/tmp/web/assets/app.js")).toBe(true);
    });

    test("rejects sibling-prefix paths", () => {
      expect(isPathWithinBaseDir("/tmp/web", "/tmp/web-malicious/secret.txt")).toBe(false);
      expect(isPathWithinBaseDir("/tmp/web", "/tmp/web/../web-malicious/secret.txt")).toBe(false);
    });
  });

  describe("Server creation", () => {
    test("should create server on unix socket", async () => {
      server = await createServer(socketPath, sessionManager, db, eventBus);
      expect(server).toBeDefined();
      expect(fs.existsSync(socketPath)).toBe(true);
    });

    test("an explicit zero disables the dashboard even with an HTTP port in the environment", async () => {
      const restore = keepEnv("CODEPIPER_HTTP_PORT");
      try {
        process.env.CODEPIPER_HTTP_PORT = String(await getAvailablePort());
        server = await createServer(socketPath, sessionManager, db, eventBus, {
          webDir: tempDir,
          httpPort: 0,
        });
        expect(server.httpPort).toBe(0);
        expect(fs.existsSync(socketPath)).toBe(true);
      } finally {
        restore();
      }
    });

    test("should throw if socket already exists", async () => {
      // Create server first time
      server = await createServer(socketPath, sessionManager, db, eventBus);

      // Try to create another server on same socket
      const db2 = new Database(":memory:");
      await db2.init();
      const eventBus2 = new EventBus();
      const sessionManager2 = new SessionManager(db2, eventBus2);
      await expect(createServer(socketPath, sessionManager2, db2, eventBus2)).rejects.toThrow();
    });

    test("cleans up unix socket when websocket startup fails", async () => {
      const blocker = net.createServer();
      await new Promise<void>((resolve, reject) => {
        blocker.once("error", reject);
        blocker.listen(0, "127.0.0.1", () => resolve());
      });

      const address = blocker.address();
      if (!address || typeof address === "string") {
        await new Promise<void>((resolve) => blocker.close(() => resolve()));
        throw new Error("Failed to allocate blocker port");
      }

      const restore = keepEnv("CODEPIPER_WS_PORT", "BUN_TEST", "NODE_ENV");
      process.env.CODEPIPER_WS_PORT = String(address.port);
      process.env.BUN_TEST = "0";
      process.env.NODE_ENV = "production";

      try {
        await expect(createServer(socketPath, sessionManager, db, eventBus)).rejects.toThrow(
          "WebSocket port"
        );
        expect(fs.existsSync(socketPath)).toBe(false);
      } finally {
        await new Promise<void>((resolve) => blocker.close(() => resolve()));
        restore();
      }
    });
  });

  describe("Health endpoint", () => {
    beforeEach(async () => {
      server = await createServer(socketPath, sessionManager, db, eventBus);
    });

    test("GET /health should return 200 OK", async () => {
      const response = await api("/health");
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data).toMatchObject({ status: "ok", zombieSessionCount: 0 });
    });

    test("GET /health should include zombie session count", async () => {
      db.createSession({
        id: "health-zombie/no-runtime",
        provider: "claude-code",
        cwd: process.cwd(),
        status: "RUNNING",
      });

      const response = await api("/health");
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data).toMatchObject({ status: "ok", zombieSessionCount: 1 });
    });

    test("health counts missing waiting terminals before detail and list reconcile them", async () => {
      const input = crypto.randomUUID();
      const permission = crypto.randomUUID();
      const base = { provider: "claude-code", cwd: tempDir } as const;
      db.createSession({ ...base, id: input, status: "NEEDS_INPUT" });
      db.createSession({ ...base, id: permission, status: "NEEDS_PERMISSION" });
      const read = async (route: string) => {
        const response = await api(route);
        expect(response.status).toBe(200);
        return response.json();
      };
      expect(await read("/health")).toMatchObject({ zombieSessionCount: 2 });
      expect(db.getSession(input)?.status).toBe("NEEDS_INPUT");
      expect(await read(`/sessions/${input}`)).toMatchObject({ session: { status: "STOPPED" } });
      expect(db.getSession(permission)?.status).toBe("NEEDS_PERMISSION");
      await read("/sessions");
      expect(db.getSession(permission)?.status).toBe("STOPPED");
      expect(await read("/health")).toMatchObject({ zombieSessionCount: 0 });
    });

    test("GET /version should return version info", async () => {
      const response = await api("/version");
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.version).toBe(version);
      expect(data).toHaveProperty("bun");
    });

    test("GET /providers should return provider capability metadata", async () => {
      const response = await api("/providers");
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(Array.isArray(data.providers)).toBe(true);
      expect(data.providers).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: "claude-code",
            capabilities: expect.objectContaining({
              nativeHooks: true,
              supportsDangerousMode: true,
            }),
            launchHints: expect.objectContaining({
              dangerousModeFlags: expect.arrayContaining(["--dangerously-skip-permissions"]),
              resumeCommands: expect.objectContaining({ resume: "claude --resume {id}" }),
            }),
          }),
          expect.objectContaining({
            id: "codex",
            capabilities: expect.objectContaining({
              nativeHooks: false,
              supportsDangerousMode: true,
            }),
            launchHints: expect.objectContaining({
              dangerousModeFlags: expect.arrayContaining([
                "--dangerously-bypass-approvals-and-sandbox",
              ]),
              resumeCommands: expect.objectContaining({ resume: "codex resume {id}" }),
            }),
          }),
        ])
      );
    });
  });

  describe("Sessions endpoints", () => {
    beforeEach(async () => {
      server = await createServer(socketPath, sessionManager, db, eventBus);
    });

    test("GET /sessions should return empty array initially", async () => {
      const response = await api("/sessions");
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data).toEqual({ sessions: [] });
    });

    test("POST /sessions should create new session", async () => {
      const response = await api("/sessions", {
        method: "POST",
        body: { provider: "claude-code", cwd: process.cwd() },
      });
      expect(response.status).toBe(201);
      const data = await response.json();
      expect(data).toHaveProperty("session");
      expect(data.session).toHaveProperty("id");
      expect(data.session.provider).toBe("claude-code");
      expect(data.session.status).toBe("STARTING");
      expect(data.session.createdAt).toBeDefined();
      expect(data.session.updatedAt).toBeDefined();
      expect(typeof data.session.pid).toBe("number");
    });

    test("POST /sessions accepts providerResume payload", async () => {
      const response = await api("/sessions", {
        method: "POST",
        body: {
          provider: "codex",
          cwd: process.cwd(),
          providerResume: {
            providerSessionId: "019c7285-ba64-7462-bbfc-4227f3e24e88",
            mode: "resume",
          },
        },
      });
      expect(response.status).toBe(201);
      const data = await response.json();
      expect(data).toHaveProperty("session");
      expect(data.session.provider).toBe("codex");
    });

    test("POST /sessions should validate required fields", async () => {
      const response = await api("/sessions", { method: "POST", body: {} });
      expect(response.status).toBe(400);
      const data = await response.json();
      expect(data).toHaveProperty("error");
    });

    test("POST /sessions should validate provider type", async () => {
      const response = await api("/sessions", {
        method: "POST",
        body: { provider: "invalid-provider", cwd: process.cwd() },
      });
      expect(response.status).toBe(400);
      const data = await response.json();
      expect(data.error).toContain("Invalid provider");
    });

    test("GET /sessions/:id should return session details", async () => {
      const session = await createSession();

      const response = await api(`/sessions/${session.id}`);
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data).toHaveProperty("session");
      expect(data.session.id).toBe(session.id);
    });

    test("GET /sessions/:id should return 404 for non-existent session", async () => {
      const response = await api("/sessions/non-existent-id");
      expect(response.status).toBe(404);
      const data = await response.json();
      expect(data).toHaveProperty("error");
    });

    test("GET /sessions/:id/output should return 404 for unknown session", async () => {
      const response = await api("/sessions/non-existent-id/output");
      expect(response.status).toBe(404);
      const data = await response.json();
      expect(data.error).toContain("Session not found");
    });

    test("GET /sessions/:id/output should return 409 for inactive known session", async () => {
      db.createSession({
        id: "inactive-session",
        provider: "claude-code",
        cwd: process.cwd(),
        status: "STOPPED",
      });

      const response = await api("/sessions/inactive-session/output");
      expect(response.status).toBe(409);
      const data = await response.json();
      expect(data.error).toContain("not actively managed");
      expect(data.status).toBe("STOPPED");
    });

    test("GET /sessions should return all sessions", async () => {
      // Create two sessions
      await createSession();
      await createSession();
      const response = await api("/sessions");
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.sessions).toHaveLength(2);
    });

    test("PUT /sessions/:id/name should set custom name for a DB-backed session", async () => {
      db.createSession({
        id: "named-session",
        provider: "claude-code",
        cwd: process.cwd(),
        status: "STOPPED",
      });

      const response = await api("/sessions/named-session/name", {
        method: "PUT",
        body: { name: "Operator Alpha" },
      });
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.session.id).toBe("named-session");
      expect(data.session.metadata.ui.customName).toBe("Operator Alpha");

      const persisted = db.getSession("named-session");
      expect(persisted?.metadata?.ui).toEqual(
        expect.objectContaining({ customName: "Operator Alpha" })
      );
    });

    test("PUT /sessions/:id/name should set custom name for an active session", async () => {
      const session = await createSession();
      const response = await api(`/sessions/${session.id}/name`, {
        method: "PUT",
        body: { name: "Live Operator" },
      });
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.session.metadata.ui.customName).toBe("Live Operator");

      const persisted = db.getSession(session.id);
      expect(persisted?.metadata?.ui).toEqual(
        expect.objectContaining({ customName: "Live Operator" })
      );
    });

    test("PUT /sessions/:id/name should clear custom name and preserve other metadata", async () => {
      db.createSession({
        id: "named-session-clear",
        provider: "claude-code",
        cwd: process.cwd(),
        status: "STOPPED",
        metadata: {
          security: { dangerousMode: true },
          ui: { customName: "Old name" },
        },
      });

      const response = await api("/sessions/named-session-clear/name", {
        method: "PUT",
        body: { name: "" },
      });
      expect(response.status).toBe(200);
      const data = await response.json();
      const metadata = data.session.metadata as Record<string, unknown>;
      expect((metadata.ui as Record<string, unknown> | undefined)?.customName).toBeUndefined();
      expect((metadata.security as Record<string, unknown>)?.dangerousMode).toBe(true);

      const persisted = db.getSession("named-session-clear");
      const persistedMetadata = persisted?.metadata as Record<string, unknown> | undefined;
      expect((persistedMetadata?.ui as Record<string, unknown> | undefined)?.customName).toBe(
        undefined
      );
      expect((persistedMetadata?.security as Record<string, unknown>)?.dangerousMode).toBe(true);
    });

    test("PUT /sessions/:id/name should validate payload shape", async () => {
      db.createSession({
        id: "named-session-validate",
        provider: "claude-code",
        cwd: process.cwd(),
        status: "STOPPED",
      });

      const rename = (body: object) =>
        api("/sessions/named-session-validate/name", { method: "PUT", body });
      expect((await rename({})).status).toBe(400);
      expect((await rename({ name: 42 })).status).toBe(400);
      expect((await rename({ name: "a".repeat(81) })).status).toBe(400);
    });

    test("PUT /sessions/:id/name should return 404 for unknown session", async () => {
      const response = await api("/sessions/non-existent-id/name", {
        method: "PUT",
        body: { name: "Ghost" },
      });
      expect(response.status).toBe(404);
    });
  });

  describe("Session control endpoints", () => {
    let sessionId: string;

    beforeEach(async () => {
      server = await createServer(socketPath, sessionManager, db, eventBus);
      sessionId = (await createSession()).id;
    });

    async function statusOf(id: string) {
      const response = await api(`/sessions/${id}`);
      return (await response.json()).session.status;
    }

    test("POST /sessions/:id/stop should stop session gracefully", async () => {
      const response = await api(`/sessions/${sessionId}/stop`, { method: "POST" });
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data).toHaveProperty("success");
      expect(data.success).toBe(true);
    });

    test("POST /sessions/:id/kill should force kill session", async () => {
      const response = await api(`/sessions/${sessionId}/kill`, { method: "POST" });
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data).toHaveProperty("success");
      expect(data.success).toBe(true);
      expect(await statusOf(sessionId)).toBe("STOPPED");
    });

    test("a session takes text and is STOPPED after stop", async () => {
      const sent = await api(`/sessions/${sessionId}/send`, {
        method: "POST",
        body: { text: "echo test", newline: true },
      });
      expect(sent.status).toBe(200);
      const read = await api(`/sessions/${sessionId}`);
      expect(read.status).toBe(200);
      expect((await read.json()).session.id).toBe(sessionId);
      const stopped = await api(`/sessions/${sessionId}/stop`, { method: "POST" });
      expect(stopped.status).toBe(200);
      expect(await statusOf(sessionId)).toBe("STOPPED");
    });

    test("stops one of several sessions and leaves the others", async () => {
      const ids = [sessionId, (await createSession()).id, (await createSession()).id];
      const { sessions } = await (await api("/sessions")).json();
      expect(sessions).toHaveLength(3);
      for (const id of ids) {
        const sent = await api(`/sessions/${id}/send`, {
          method: "POST",
          body: { text: `echo Session ${id}`, newline: true },
        });
        // claude command may exit immediately in test env
        expect([200, 500]).toContain(sent.status);
      }
      const stopped = await api(`/sessions/${ids[0]}/stop`, { method: "POST" });
      expect(stopped.status).toBe(200);
      expect(await statusOf(ids[0])).toBe("STOPPED");
      expect(await statusOf(ids[1])).not.toBe("STOPPED");
    });

    test("POST /sessions/:id/recover should recover active session handle", async () => {
      const response = await api(`/sessions/${sessionId}/recover`, { method: "POST" });
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data).toHaveProperty("session");
      expect(data.session.id).toBe(sessionId);
    });

    test("POST /sessions/:id/stop should return 404 for non-existent session", async () => {
      const response = await api("/sessions/non-existent-id/stop", { method: "POST" });
      expect(response.status).toBe(404);
    });
  });

  describe("Input endpoints", () => {
    let sessionId: string;

    beforeEach(async () => {
      server = await createServer(socketPath, sessionManager, db, eventBus);
      sessionId = (await createSession()).id;
    });

    test("POST /sessions/:id/send should send text to session", async () => {
      const response = await api(`/sessions/${sessionId}/send`, {
        method: "POST",
        body: { text: "Hello world" },
      });
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data).toHaveProperty("success");
      expect(data.success).toBe(true);
    });

    test("POST /sessions/:id/send should send text with newline", async () => {
      const response = await api(`/sessions/${sessionId}/send`, {
        method: "POST",
        body: { text: "Hello world", newline: true },
      });
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.success).toBe(true);
    });

    test("POST /sessions/:id/send should validate text field", async () => {
      const response = await api(`/sessions/${sessionId}/send`, { method: "POST", body: {} });
      expect(response.status).toBe(400);
      const data = await response.json();
      expect(data).toHaveProperty("error");
    });

    test("POST /sessions/:id/keys should send keys to session", async () => {
      const response = await api(`/sessions/${sessionId}/keys`, {
        method: "POST",
        body: { keys: ["ctrl+c", "enter"] },
      });

      // claude command may exit immediately in test environments (no binary/auth),
      // resulting in 500 when tmux pane is gone
      expect([200, 500]).toContain(response.status);
      if (response.status === 200) {
        const data = await response.json();
        expect(data.success).toBe(true);
      }
    });

    test("POST /sessions/:id/keys should validate keys field", async () => {
      const response = await api(`/sessions/${sessionId}/keys`, { method: "POST", body: {} });
      expect(response.status).toBe(400);
      const data = await response.json();
      expect(data).toHaveProperty("error");
    });

    test("POST /sessions/:id/send should return 404 for non-existent session", async () => {
      const response = await api("/sessions/non-existent-id/send", {
        method: "POST",
        body: { text: "Hello" },
      });
      expect(response.status).toBe(404);
    });
  });

  describe("WebSocket clients", () => {
    beforeEach(async () => {
      server = await createServer(socketPath, sessionManager, db, eventBus);
    });

    /** Subscribes a client to the topic and returns the list of messages that it receives. */
    function listen(topic: string) {
      const received: any[] = [];
      const ws = {
        readyState: 1,
        send(data: string) {
          received.push(JSON.parse(data));
        },
        close() {
          this.readyState = 3;
        },
      } as any;
      server.wsManager.handleConnection(ws);
      server.wsManager.handleMessage(ws, { op: "subscribe", topic });
      return received;
    }

    test("a session change reaches the sessions topic", async () => {
      const session = await createSession();
      const received = listen("sessions");
      server.wsManager.broadcastSessionChange(session);
      expect(received.length).toBeGreaterThan(0);
      expect(received[0].topic).toBe("sessions");
      expect(received[0].id).toBe(session.id);
    });

    test("an event on the bus reaches every client of its session", async () => {
      const { id } = await createSession();
      const topic = `session:${id}:events`;
      const clients = [listen(topic), listen(topic)];
      server.eventBus.emit("session:event", {
        sessionId: id,
        type: "SessionStart",
        timestamp: new Date(),
        payload: { cwd: process.cwd() },
      });
      for (const received of clients) {
        expect(received.length).toBeGreaterThan(0);
        expect(received[0].topic).toBe(topic);
        expect(received[0].data.type).toBe("SessionStart");
      }
    });

    test("a client gets the events of its own session only", async () => {
      const [own, other] = [await createSession(), await createSession()];
      const received = listen(`session:${own.id}:events`);
      for (const { id } of [own, other]) {
        server.eventBus.emit("session:event", {
          sessionId: id,
          type: "SessionStart",
          timestamp: new Date(),
          payload: {},
        });
      }
      expect(received.length).toBe(1);
      expect(received[0].topic).toBe(`session:${own.id}:events`);
    });
  });

  describe("Error handling", () => {
    beforeEach(async () => {
      server = await createServer(socketPath, sessionManager, db, eventBus);
    });

    test("should return 404 for unknown routes", async () => {
      const response = await api("/unknown-route");
      expect(response.status).toBe(404);
      const data = await response.json();
      expect(data).toHaveProperty("error");
    });

    test("should return 405 for unsupported methods", async () => {
      const response = await api("/health", { method: "POST" });
      expect(response.status).toBe(405);
      const data = await response.json();
      expect(data).toHaveProperty("error");
    });

    test("should handle malformed JSON", async () => {
      const response = await fetch("http://localhost/sessions", {
        method: "POST",
        unix: socketPath,
        headers: { "Content-Type": "application/json" },
        body: "invalid json {",
      });
      expect(response.status).toBe(400);
      const data = await response.json();
      expect(data).toHaveProperty("error");
    });

    test("should return 404 for removed web MFA disable endpoint", async () => {
      const response = await api("/auth/mfa/disable", {
        method: "POST",
        body: { password: "irrelevant", totpCode: "000000" },
      });
      expect(response.status).toBe(404);
      const data = await response.json();
      expect(data).toHaveProperty("error");
    });
  });

  describe("Policy/workspace/env-set semantics parity", () => {
    const transports = ["unix", "http"] as const;
    let webDir: string;

    beforeEach(async () => {
      // Session row used by /sessions/:id/policy-sets tests (DB-only, no tmux dependency).
      db.createSession({
        id: "route-semantics-session",
        provider: "claude-code",
        cwd: process.cwd(),
        status: "RUNNING",
      });

      // Workflow fixtures for route-level workflow parity tests.
      const workflowDb = createWorkflowDb(db);
      workflowDb.createWorkflow({
        id: "route-semantics-workflow",
        name: "Route Semantics Workflow",
        definition: {
          name: "Route Semantics Workflow",
          steps: [{ name: "log", type: "log", message: "ok" }],
        },
      });
      workflowDb.createExecution({
        id: "route-semantics-exec",
        workflowId: "route-semantics-workflow",
        status: "running",
      });

      webDir = await startWeb();
    });

    test("negotiates gzip and validators only for hashed dashboard bundles", async () => {
      const dir = path.join(webDir, "assets");
      fs.mkdirSync(dir);
      const filename = "entry-abc12345.js";
      const source = "const value=1;\n".repeat(500);
      fs.writeFileSync(path.join(dir, filename), source);
      const zipped = Bun.gzipSync(source);
      fs.writeFileSync(path.join(dir, `${filename}.gz`), zipped);
      const asset = web(`/assets/${filename}`);
      const compressed = await fetch(asset, {
        decompress: false,
        headers: { "Accept-Encoding": "br, gzip" },
      });
      expect(compressed.status).toBe(200);
      expect(compressed.headers.get("Content-Encoding")).toBe("gzip");
      expect(compressed.headers.get("Content-Type")).toContain("javascript");
      expect(compressed.headers.get("Cache-Control")).toContain("immutable");
      expect(compressed.headers.get("Vary")).toBe("Accept-Encoding");
      expect(compressed.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(await compressed.bytes()).toEqual(zipped);
      const identity = await fetch(asset, { headers: { "Accept-Encoding": "gzip;q=0, *;q=1" } });
      expect(identity.headers.get("Content-Encoding")).toBeNull();
      expect(await identity.text()).toBe(source);
      const tag = identity.headers.get("ETag");
      expect(tag).toBeTruthy();
      const same = await fetch(asset, { headers: { "If-None-Match": `"different", ${tag}` } });
      expect(same.status).toBe(304);
      expect(await same.text()).toBe("");
      const head = await fetch(asset, {
        method: "HEAD",
        headers: { "Accept-Encoding": "gzip" },
        decompress: false,
      });
      expect(head.headers.get("Content-Length")).toBe(String(zipped.length));
      expect(await head.text()).toBe("");
      for (const route of ["/", "/parallel", "/api/health"]) {
        const response = await fetch(web(route));
        expect(response.headers.get("Cache-Control")).toBe("no-store");
        expect(response.headers.get("Content-Encoding")).toBeNull();
        await response.text();
      }
      fs.unlinkSync(path.join(dir, `${filename}.gz`));
      expect(
        (await fetch(asset, { headers: { "Accept-Encoding": "identity;q=0, gzip" } })).status
      ).toBe(406);
      expect(await (await fetch(asset)).text()).toBe(source);
      expect(chooseGzip("GZIP; q=0.5, identity;q=0.7", true)).toBe("identity");
      expect(chooseGzip("gzip;q=0, *;q=0", true)).toBe("unacceptable");
      expect(chooseGzip("*;q=0.1", true)).toBe("gzip");
      expect(chooseGzip(null, true)).toBe("identity");
      expect(chooseGzip("gzip;q=invalid", true)).toBe("identity");
    });

    test("serves npm-extracted gzip even when older, but rejects a stale same-length source", async () => {
      const dir = path.join(webDir, "assets");
      fs.mkdirSync(dir);
      const filename = "bundle-zip12345.css";
      const file = path.join(dir, filename);
      const zipped = `${file}.gz`;
      const source = "body{color:red}\n".repeat(1000);
      fs.writeFileSync(file, source);
      fs.writeFileSync(zipped, Bun.gzipSync(source, { library: "libdeflate" }));
      fs.utimesSync(zipped, 1, 1);
      const url = web(`/assets/${filename}`);
      const options = { decompress: false, headers: { "Accept-Encoding": "gzip" } };
      const first = await fetch(url, options);
      expect(first.headers.get("Content-Encoding")).toBe("gzip");
      expect(new TextDecoder().decode(Bun.gunzipSync(await first.bytes()))).toBe(source);
      const next = source.replaceAll("red", "tan");
      expect(next.length).toBe(source.length);
      fs.writeFileSync(file, next);
      fs.utimesSync(file, 5, 5);
      const changed = await fetch(url, options);
      expect(changed.headers.get("Content-Encoding")).toBeNull();
      expect(await changed.text()).toBe(next);
      expect(
        (await fetch(url, { headers: { "Accept-Encoding": "gzip, identity;q=0" } })).status
      ).toBe(406);
      fs.writeFileSync(zipped, Bun.gzipSync(next));
      fs.utimesSync(zipped, 3, 3);
      const fresh = await fetch(url, options);
      expect(fresh.headers.get("Content-Encoding")).toBe("gzip");
      expect(new TextDecoder().decode(Bun.gunzipSync(await fresh.bytes()))).toBe(next);
    });

    test("returns 409 for duplicate policy-set creation on both transports", async () => {
      for (const transport of transports) {
        const setId = `dup-policy-set-${transport}`;
        const createA = await api("/policy-sets", {
          transport,
          method: "POST",
          body: { id: setId, name: `Duplicate Set ${transport}` },
        });
        expect(createA.status).toBe(201);

        const createB = await api("/policy-sets", {
          transport,
          method: "POST",
          body: { id: setId, name: `Duplicate Set ${transport} 2` },
        });
        expect(createB.status).toBe(409);
      }
    });

    test("returns 422 for unresolved policy-set policy references on both transports", async () => {
      for (const transport of transports) {
        const res = await api("/policy-sets", {
          transport,
          method: "POST",
          body: {
            id: `missing-policy-ref-${transport}`,
            name: `Missing Policy Ref ${transport}`,
            policyIds: ["non-existent-policy"],
          },
        });
        expect(res.status).toBe(422);
      }
    });

    test("returns 409 when applying an already-applied policy set on both transports", async () => {
      for (const transport of transports) {
        const setId = `already-applied-${transport}`;
        const createSet = await api("/policy-sets", {
          transport,
          method: "POST",
          body: { id: setId, name: `Already Applied ${transport}` },
        });
        expect(createSet.status).toBe(201);

        const apply = () =>
          api("/sessions/route-semantics-session/policy-sets", {
            transport,
            method: "POST",
            body: { policySetId: setId },
          });
        expect((await apply()).status).toBe(200);
        expect((await apply()).status).toBe(409);
      }
    });

    test("serves only session-relative path names on both transports", async () => {
      const cwd = path.join(tempDir, "sample project");
      fs.mkdirSync(cwd);
      fs.writeFileSync(path.join(cwd, "notes.md"), "fixture");
      db.createSession({ id: "path-list", provider: "codex", cwd, status: "RUNNING" });
      for (const transport of transports) {
        const response = await api("/sessions/path-list/paths", {
          transport,
          method: "POST",
          body: { query: "notes" },
        });
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.json()).toEqual({
          git: false,
          paths: ["notes.md"],
          nextOffset: null,
        });
      }
    });

    test("returns 422 for empty workspace updates on both transports", async () => {
      for (const transport of transports) {
        const create = await api("/workspaces", {
          transport,
          method: "POST",
          body: { name: `ws-${transport}-${Date.now()}`, path: process.cwd() },
        });
        expect(create.status).toBe(201);
        const { workspace } = await create.json();

        const update = await api(`/workspaces/${workspace.id}`, {
          transport,
          method: "PUT",
          body: {},
        });
        expect(update.status).toBe(422);
      }
    });

    test("returns 422 for empty env-set updates on both transports", async () => {
      for (const transport of transports) {
        const create = await api("/env-sets", {
          transport,
          method: "POST",
          body: { name: `env-${transport}-${Date.now()}`, vars: { SAMPLE_KEY: "sample-value" } },
        });
        expect(create.status).toBe(201);
        const { envSet } = await create.json();

        const update = await api(`/env-sets/${envSet.id}`, { transport, method: "PUT", body: {} });
        expect(update.status).toBe(422);
      }
    });

    test("returns 422 for invalid policy decision query limits on both transports", async () => {
      for (const transport of transports) {
        const res = await api("/policy-decisions?limit=0", { transport });
        expect(res.status).toBe(422);
      }
    });

    test("returns execution details by execution-id route on both transports", async () => {
      for (const transport of transports) {
        const res = await api("/workflows/executions/route-semantics-exec", { transport });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.execution.id).toBe("route-semantics-exec");
        expect(body.execution.workflowId).toBe("route-semantics-workflow");
      }
    });

    test("returns 404 for nested workflow execution ownership mismatch on both transports", async () => {
      for (const transport of transports) {
        const res = await api("/workflows/non-matching-workflow/executions/route-semantics-exec", {
          transport,
        });
        expect(res.status).toBe(404);
      }
    });

    test("returns 200 for execution-id cancel route on both transports", async () => {
      for (const transport of transports) {
        const workflowDb = createWorkflowDb(db);
        const executionId = `route-semantics-cancel-${transport}`;
        workflowDb.createExecution({
          id: executionId,
          workflowId: "route-semantics-workflow",
          status: "running",
        });

        const res = await api(`/workflows/executions/${executionId}/cancel`, {
          transport,
          method: "POST",
        });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.success).toBe(true);
        expect(body.cancelMode).toBe("fallback");

        const execution = workflowDb.getExecution(executionId);
        expect(execution?.status).toBe("cancelled");
      }
    });

    test("returns 422 for invalid workflow execution list queries on both transports", async () => {
      for (const transport of transports) {
        const invalidStatus = await api(
          "/workflows/route-semantics-workflow/executions?status=bogus",
          { transport }
        );
        expect(invalidStatus.status).toBe(422);

        const invalidLimit = await api("/workflows/route-semantics-workflow/executions?limit=0", {
          transport,
        });
        expect(invalidLimit.status).toBe(422);
      }
    });
  });

  describe("HTTP API CSRF protection", () => {
    beforeEach(async () => {
      await startWeb();
    });

    const setup = (headers = {}) =>
      fetch(web("/api/auth/setup"), {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ password: "test-password-123" }),
      });

    test("should block cross-origin mutating API requests", async () => {
      const response = await setup({ Origin: "http://malicious.invalid" });
      expect(response.status).toBe(403);
      const body = await response.json();
      expect(body.error).toBe("Cross-site request blocked");
    });

    test("should allow same-origin mutating API requests", async () => {
      const response = await setup({ Origin: `http://127.0.0.1:${server.httpPort}` });
      // Auth service is not configured in this test harness; request should pass CSRF checks.
      expect(response.status).toBe(500);
    });

    test("should allow mutating API requests without Origin/Referer headers", async () => {
      const response = await setup();
      // Non-browser clients (no Origin/Referer) are allowed.
      expect(response.status).toBe(500);
    });

    test("should not apply CSRF blocking to safe methods", async () => {
      const response = await fetch(web("/api/health"), {
        headers: { Origin: "http://malicious.invalid" },
      });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.status).toBe("ok");
    });
  });

  describe("Static file serving security", () => {
    let webDir: string;
    let secret: string;

    beforeEach(async () => {
      webDir = await startWeb();
      fs.writeFileSync(path.join(webDir, "safe.txt"), "safe file");
      secret = path.join(tempDir, "web-malicious", "secret.txt");
      fs.mkdirSync(path.dirname(secret));
      fs.writeFileSync(secret, "top-secret-content");
    });

    test("serves files from the configured web directory", async () => {
      const response = await fetch(web("/safe.txt"));
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).toBe("safe file");
    });

    test("lets the dashboard itself, and nobody else, ask for the microphone", async () => {
      const response = await fetch(web("/sessions/one"));
      expect(await response.text()).toContain("<body>ok</body>");
      expect(response.headers.get("Permissions-Policy")).toContain("microphone=(self)");
    });

    test("blocks raw path traversal to sibling directories", async () => {
      const response = await rawHttpGet(server.httpPort, "/../web-malicious/secret.txt");
      // Bun normalizes traversal segments before handler routing; assert non-leakage.
      expect(response.body.includes("top-secret-content")).toBe(false);
    });

    test("blocks symlink escape outside web root", async () => {
      try {
        fs.symlinkSync(secret, path.join(webDir, "leak.txt"));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "EPERM" || code === "EOPNOTSUPP") {
          return;
        }
        throw error;
      }

      const response = await fetch(web("/leak.txt"));
      expect(response.status).toBe(403);
      const text = await response.text();
      expect(text.includes("top-secret-content")).toBe(false);
    });
  });

  describe("HTTP API rate limiting", () => {
    const restore = keepEnv("CODEPIPER_API_RATE_LIMIT_MAX", "CODEPIPER_API_RATE_LIMIT_WINDOW_MS");
    afterEach(restore);

    test("should return 429 with Retry-After when HTTP API rate limit is exceeded", async () => {
      process.env.CODEPIPER_API_RATE_LIMIT_MAX = "2";
      process.env.CODEPIPER_API_RATE_LIMIT_WINDOW_MS = "60000";
      await startWeb();

      const url = web("/api/health");
      const r1 = await fetch(url);
      const r2 = await fetch(url);
      const r3 = await fetch(url);

      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(r3.status).toBe(429);
      expect(r3.headers.get("Retry-After")).toBeTruthy();

      const body = await r3.json();
      expect(body.error).toBe("Too many requests");
      expect(body.retryAfter).toBeGreaterThanOrEqual(1);
    });

    test("should not rate-limit Unix socket API requests", async () => {
      process.env.CODEPIPER_API_RATE_LIMIT_MAX = "1";
      process.env.CODEPIPER_API_RATE_LIMIT_WINDOW_MS = "60000";
      await startWeb();

      const r1 = await api("/health");
      const r2 = await api("/health");
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
    });
  });
});
