import { expect, test } from "bun:test";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EventBus } from "@codepiper/core";
import { Database } from "../db/db";
import { SessionManager } from "../sessions/sessionManager";
import { createServer, type DaemonServer } from "./server";

async function expectPane(manager: SessionManager, id: string, text: string) {
  const deadline = Date.now() + 3000;
  let output = "";
  do {
    output = await manager.getSessionOutput(id);
    if (output.includes(text)) break;
    await Bun.sleep(25);
  } while (Date.now() < deadline);
  expect(output).toContain(text);
}

async function expectBlockedWebSocketInput(server: DaemonServer, sessionId: string) {
  server.db.createPolicy({
    id: "terminal-policy",
    name: "Check terminal input",
    sessionId,
    enabled: true,
    priority: 100,
    rules: [
      { id: "deny-text", action: "deny", tool: "terminal_input" },
      { id: "ask-keys", action: "ask", tool: "terminal_keys" },
    ],
  });
  const socket = new WebSocket(`ws://127.0.0.1:${server.wsPort}/ws`);
  const signal = AbortSignal.timeout(3000);
  try {
    await once(socket, "open", { signal });
    for (const message of [
      { op: "pty_input", data: "test" },
      { op: "pty_key", key: "enter" },
      { op: "pty_paste", data: "paste", chunkIndex: 0, chunkCount: 1 },
    ]) {
      const reply = once(socket, "message", { signal });
      socket.send(JSON.stringify({ ...message, sessionId, requestId: message.op }));
      const [event] = await reply;
      expect(JSON.parse(event.data)).toMatchObject({
        op: `${message.op}_error`,
        code: "policy_blocked",
        provider: "opencode",
        status: message.op === "pty_key" ? 409 : 403,
      });
    }
  } finally {
    socket.close();
  }
}

test("OpenCode rejects unsupported launches before touching the working directory", async () => {
  const db = new Database(":memory:");
  try {
    await db.init();
    const manager = new SessionManager(db, new EventBus());
    const options = { provider: "opencode", cwd: "/tmp", env: { PATH: "/no-such-provider" } };
    await expect(manager.createSession({ ...options, dangerousMode: true })).rejects.toThrow(
      "dangerousMode"
    );
    await expect(manager.createSession({ ...options, args: ["--auto"] })).rejects.toThrow("args");
    await expect(manager.createSession(options)).rejects.toThrow("OpenCode CLI was not found");
    expect(db.listSessions()).toHaveLength(0);
  } finally {
    db.close();
  }
});

test("OpenCode runs a fresh terminal and recovers the same live process", async () => {
  // Use a short path for Unix sockets and a private tmux server, even inside tmux.
  const root = realpathSync(mkdtempSync("/tmp/codepiper-oc-"));
  const cwd = join(root, "demo project");
  const bin = join(root, "bin");
  const unix = join(root, "daemon.sock");
  const previous = {
    HOME: process.env.HOME,
    TMUX: process.env.TMUX,
    TMUX_TMPDIR: process.env.TMUX_TMPDIR,
  };
  const db = new Database(":memory:");
  const events = new EventBus();
  const manager = new SessionManager(db, events);
  let server: DaemonServer | undefined;
  let id: string | undefined;
  try {
    process.env.HOME = root;
    process.env.TMUX_TMPDIR = root;
    delete process.env.TMUX;
    mkdirSync(cwd);
    mkdirSync(bin);
    writeFileSync(
      join(bin, "opencode"),
      `#!/bin/sh
[ -t 0 ] && [ -t 1 ] || exit 1
printf 'fixture %s %s\\n' "$#" "$1"
pwd -P
while IFS= read -r line; do printf 'received %s\\n' "$line"; done
`,
      { mode: 0o700 }
    );
    await db.init();
    server = await createServer(unix, manager, db, events);
    const post = (path: string, body = {}) =>
      fetch(`http://localhost/sessions${path}`, {
        unix,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

    // The session PATH contains only the fixture, never a real model client.
    const response = await post("", { provider: "opencode", cwd, env: { PATH: bin } });
    expect(response.status).toBe(201);
    const { session } = await response.json();
    id = session.id;
    expect(session.provider).toBe("opencode");
    expect(session.pid).toBeGreaterThan(0);
    expect(session.metadata.providerSession).toBeUndefined();
    expect(session.metadata.security).toBeUndefined();
    await expectPane(manager, session.id, "fixture 1 --standalone");
    await expectPane(manager, session.id, cwd);

    const model = await fetch(`http://localhost/sessions/${id}/model`, {
      unix,
      method: "PUT",
      body: JSON.stringify({ model: "test" }),
    });
    expect(model.status).toBe(409);
    await manager.detachAll();
    const recovered = await post(`/${id}/recover`);
    expect(recovered.status).toBe(200);
    expect((await recovered.json()).session.pid).toBe(session.pid);
    const sent = await post(`/${id}/send`, { text: "fixture input", newline: true });
    expect(sent.status).toBe(200);
    await expectPane(manager, session.id, "received fixture input");
    expect(db.getPolicyDecisionsBySessionId(session.id)).toHaveLength(1);
    await expectBlockedWebSocketInput(server, session.id);
    expect(db.getPolicyDecisionsBySessionId(session.id)).toHaveLength(4);

    expect((await post(`/${id}/kill`)).status).toBe(200);
    expect(db.getSession(session.id)?.status).toBe("STOPPED");
    const resume = await post(`/${id}/resume`);
    expect(resume.status).toBe(400);
    expect((await resume.json()).error).toContain("new OpenCode terminal");
  } finally {
    await manager.stopAll();
    if (id) {
      // A failure between detach and recovery leaves no managed process.
      Bun.spawnSync(["tmux", "kill-session", "-t", `codepiper-${id}`], { stderr: "ignore" });
    }
    if (server) await server.stop();
    else db.close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);
