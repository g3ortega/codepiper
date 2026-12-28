import { expect, spyOn, test } from "bun:test";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { EventBus } from "@codepiper/core";
import type { ServerWebSocket } from "bun";
import { Database } from "../db/db";
import { SessionManager } from "../sessions/sessionManager";
import { createServer } from "./server";
import { MAX_WS_MESSAGE_BYTES, WS_INPUT_PAUSE_COUNT } from "./ws";

async function until(condition: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for WebSocket event");
    await Bun.sleep(5);
  }
}

async function connect(port: number) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const messages: Record<string, unknown>[] = [];
  socket.onmessage = ({ data }) => messages.push(JSON.parse(data));
  await once(socket, "open", { signal: AbortSignal.timeout(3000) });
  return {
    socket,
    messages,
    send: (message: Record<string, unknown>) => socket.send(JSON.stringify(message)),
  };
}

test("a busy Bun socket pauses, drains in order and reconnects without holding another tab", async () => {
  const root = mkdtempSync("/tmp/cp-ws-flow-");
  const db = new Database(":memory:");
  const events = new EventBus();
  const sessions = new SessionManager(db, events);
  const gate = Promise.withResolvers<void>();
  const calls: string[] = [];
  const peers: ServerWebSocket<unknown>[] = [];
  let restoreOpen: (() => void) | undefined;
  let server: Awaited<ReturnType<typeof createServer>> | undefined;
  try {
    await db.init();
    for (const id of ["slow", "fast"]) {
      db.createSession({ id, provider: "opencode", cwd: root, status: "RUNNING" });
    }
    sessions.sendText = async (id, data) => {
      calls.push(`${id}:${data}`);
      if (data === "hold") await gate.promise;
    };
    sessions.sendKeys = async (id, [key]) => {
      calls.push(`${id}:${key}`);
    };
    server = await createServer(join(root, "ws.sock"), sessions, db, events);
    const { wsManager, wsPort } = server;
    const open = wsManager.handleConnection.bind(wsManager);
    const spy = spyOn(wsManager, "handleConnection").mockImplementation((ws) => {
      peers.push(ws);
      open(ws);
    });
    restoreOpen = () => spy.mockRestore();
    const a = await connect(wsPort);
    const b = await connect(wsPort);
    a.send({ op: "pty_input", sessionId: "slow", requestId: "first", data: "hold" });
    for (let i = 1; i < WS_INPUT_PAUSE_COUNT; i++) {
      a.send({ op: "pty_key", sessionId: "slow", requestId: `key-${i}`, key: `key-${i}` });
    }
    await until(() => peers[0]?.isPaused === true);
    a.send({ op: "pty_key", sessionId: "slow", requestId: "last", key: "enter" });
    b.send({ op: "pty_input", sessionId: "slow", requestId: "same", data: "other-tab" });
    b.send({ op: "pty_input", sessionId: "fast", requestId: "independent", data: "fast" });
    await until(() => b.messages.length === 1);
    expect(b.messages[0]?.requestId).toBe("independent");
    expect(calls).toEqual(["slow:hold", "fast:fast"]);
    expect(db.getPolicyDecisionsBySessionId("slow")).toHaveLength(1);
    expect(peers[1]?.isPaused).toBe(false);
    expect(wsManager.getTelemetrySnapshot().inputQueuePauses).toBe(1);

    // A policy changed during the pause. Queued text must be checked when dispatched.
    db.createPolicy({
      id: "reject-one",
      sessionId: "slow",
      name: "Hold text",
      enabled: true,
      priority: 100,
      rules: [{ id: "block", action: "deny", tool: "terminal_input" }],
    });
    gate.resolve();
    await until(() => a.messages.length === WS_INPUT_PAUSE_COUNT + 1 && b.messages.length === 2);
    expect(peers[0]?.isPaused).toBe(false);
    expect(a.messages.map((message) => message.requestId)).toEqual([
      "first",
      ...Array.from({ length: WS_INPUT_PAUSE_COUNT - 1 }, (_, i) => `key-${i + 1}`),
      "last",
    ]);
    expect(b.messages[1]).toMatchObject({
      op: "pty_input_error",
      requestId: "same",
      code: "policy_blocked",
      provider: "opencode",
      status: 403,
    });
    expect(calls).not.toContain("slow:other-tab");
    expect(calls.at(-1)).toBe("slow:enter");
    expect(db.getPolicyDecisionsBySessionId("slow")).toHaveLength(WS_INPUT_PAUSE_COUNT + 2);

    const topic = "session:slow:pty";
    wsManager.broadcastPtyData("slow", "before");
    a.socket.close();
    await until(() => wsManager.getConnectionCount() === 1);
    wsManager.broadcastPtyData("slow", "missed");
    const reconnected = await connect(wsPort);
    reconnected.send({ op: "subscribe", topic, sinceSeq: 1 });
    await until(() => reconnected.messages.length === 1);
    wsManager.broadcastPtyData("slow", "current");
    await until(() => reconnected.messages.length === 2);
    expect(reconnected.messages).toEqual([
      { topic, type: "pty_output", seq: 2, data: "missed" },
      { topic, type: "pty_output", seq: 3, data: "current" },
    ]);

    const closed = once(reconnected.socket, "close", { signal: AbortSignal.timeout(3000) });
    reconnected.socket.send("a".repeat(MAX_WS_MESSAGE_BYTES + 1));
    expect((await closed)[0].code).toBe(1009);
    b.socket.close();
    await until(() => wsManager.getConnectionCount() === 0);
  } finally {
    restoreOpen?.();
    gate.resolve();
    if (server) await server.stop();
    else db.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);

test("Bun drain delivers a current screen to a paused reader without repeating the accepted frame", async () => {
  const root = mkdtempSync("/tmp/cp-ws-drain-");
  const db = new Database(":memory:");
  const events = new EventBus();
  let server: Awaited<ReturnType<typeof createServer>> | undefined;
  let paused: WebSocket | undefined;
  try {
    await db.init();
    server = await createServer(join(root, "ws.sock"), new SessionManager(db, events), db, events);
    const { wsManager, wsPort } = server;
    const slow = await connect(wsPort);
    const fast = await connect(wsPort);
    slow.send({ op: "subscribe", topic: "session:screen:pty" });
    for (const tab of [slow, fast]) {
      tab.send({ op: "subscribe", topic: "sessions" });
      tab.send({ op: "hello" });
    }
    await until(() => slow.messages.length === 1 && fast.messages.length === 1);
    paused = slow.socket;
    paused.pause();
    const largeScreen = "x".repeat(256 * 1024);
    let sent = 0;
    // Stop at the first actual backpressure signal. Socket buffer sizes vary by OS.
    while (wsManager.getTelemetrySnapshot().sendBackpressureSignals === 0 && sent < 64) {
      wsManager.broadcastPtyData("screen", largeScreen);
      sent++;
    }
    expect(wsManager.getTelemetrySnapshot().sendBackpressureSignals).toBe(1);
    for (let i = 0; i < 300; i++) wsManager.broadcastPtyData("screen", `screen-${i}`);
    wsManager.broadcastSessionChange({ type: "session_updated" });
    await until(() => fast.messages.length === 2);
    expect(fast.messages[1]?.type).toBe("session_updated");
    expect(slow.messages).toHaveLength(1);
    paused.resume();
    await until(() => slow.messages.at(-1)?.type === "session_updated");
    expect(slow.messages.slice(1, -1).map((msg) => msg.seq)).toEqual([
      ...Array.from({ length: sent }, (_, i) => i + 1),
      sent + 300,
    ]);
    expect(slow.messages.at(-2)?.data).toBe("screen-299");
    expect(wsManager.getTelemetrySnapshot().sendQueueOverflows).toBe(0);
  } finally {
    if (paused?.isPaused) paused.resume();
    if (server) await server.stop();
    else db.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);
