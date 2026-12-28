import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";

type WebSocketModule = typeof import("./websocket");

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;

  readyState = MockWebSocket.OPEN;
  sentMessages: Array<string | Uint8Array> = [];
  url: string;

  // Keep constructor signature compatible with browser WebSocket.
  constructor(url: string) {
    this.url = url;
  }

  send(message: string | Uint8Array): number {
    this.sentMessages.push(message);
    return 1;
  }

  close(): void {
    this.readyState = MockWebSocket.CLOSED;
  }
}

describe("WebSocketManager input request lifecycle", () => {
  let WebSocketManager: WebSocketModule["WebSocketManager"];
  let originalWindow: unknown;
  let originalWebSocket: unknown;

  beforeAll(async () => {
    originalWindow = (globalThis as { window?: unknown }).window;
    originalWebSocket = (globalThis as { WebSocket?: unknown }).WebSocket;

    (globalThis as { window?: unknown }).window = {
      location: {
        protocol: "http:",
        host: "localhost:3000",
      },
    };
    (globalThis as { WebSocket?: unknown }).WebSocket = MockWebSocket;

    const mod = await import("./websocket");
    WebSocketManager = mod.WebSocketManager;
  });

  afterAll(() => {
    (globalThis as { window?: unknown }).window = originalWindow;
    (globalThis as { WebSocket?: unknown }).WebSocket = originalWebSocket;
  });

  beforeEach(() => {
    mock.restore();
  });

  function pendingRequestCount(manager: unknown): number {
    return (manager as unknown as { pendingInputRequests: Map<string, unknown> })
      .pendingInputRequests.size;
  }

  test("clears pending request on matched pty_input_ack", () => {
    const manager = new WebSocketManager("ws://localhost:3000/ws");
    const ws = new MockWebSocket("ws://localhost:3000/ws");
    (manager as unknown as { ws: unknown }).ws = ws;

    const fallback = mock(() => {});
    const sent = manager.sendPtyInput("session-1", "echo hi\n", { onDispatchError: fallback });
    expect(sent).toBe(true);
    expect(pendingRequestCount(manager)).toBe(1);

    const outbound = JSON.parse(String(ws.sentMessages[0])) as { requestId: string };
    (manager as unknown as { handleMessage: (message: unknown) => void }).handleMessage({
      op: "pty_input_ack",
      sessionId: "session-1",
      requestId: outbound.requestId,
    });

    expect(pendingRequestCount(manager)).toBe(0);
    expect(fallback).not.toHaveBeenCalled();
    const telemetry = manager.getTelemetrySnapshot();
    expect(telemetry.ptyInputAcksReceived).toBe(1);
    expect(telemetry.ptyInputAckUnmatched).toBe(0);
  });

  test("invokes fallback and clears pending request on matched pty_key_error", async () => {
    const manager = new WebSocketManager("ws://localhost:3000/ws");
    const ws = new MockWebSocket("ws://localhost:3000/ws");
    (manager as unknown as { ws: unknown }).ws = ws;

    const fallback = mock(async () => {});
    const sent = manager.sendPtyKey("session-2", "enter", { onDispatchError: fallback });
    expect(sent).toBe(true);

    const outbound = JSON.parse(String(ws.sentMessages[0])) as { requestId: string };
    (manager as unknown as { handleMessage: (message: unknown) => void }).handleMessage({
      op: "pty_key_error",
      sessionId: "session-2",
      requestId: outbound.requestId,
      error: "Failed to deliver PTY key input",
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(pendingRequestCount(manager)).toBe(0);
    const telemetry = manager.getTelemetrySnapshot();
    expect(telemetry.ptyKeyErrorsReceived).toBe(1);
    expect(telemetry.ptyKeyFallbackTriggered).toBe(1);
  });

  test("matches compatibility error path without requestId using op+session", async () => {
    const manager = new WebSocketManager("ws://localhost:3000/ws");
    const ws = new MockWebSocket("ws://localhost:3000/ws");
    (manager as unknown as { ws: unknown }).ws = ws;

    const fallback = mock(async () => {});
    const sent = manager.sendPtyInput("session-compat", "echo compat\n", {
      onDispatchError: fallback,
    });
    expect(sent).toBe(true);
    expect(pendingRequestCount(manager)).toBe(1);

    (manager as unknown as { handleMessage: (message: unknown) => void }).handleMessage({
      op: "pty_input_error",
      sessionId: "session-compat",
      error: "Failed to deliver PTY input",
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(pendingRequestCount(manager)).toBe(0);
  });

  test("increments unmatched ack telemetry for unknown request", () => {
    const manager = new WebSocketManager("ws://localhost:3000/ws");
    const ws = new MockWebSocket("ws://localhost:3000/ws");
    (manager as unknown as { ws: unknown }).ws = ws;

    (manager as unknown as { handleMessage: (message: unknown) => void }).handleMessage({
      op: "pty_input_ack",
      sessionId: "session-3",
      requestId: "unknown-request-id",
    });

    const telemetry = manager.getTelemetrySnapshot();
    expect(telemetry.ptyInputAcksReceived).toBe(1);
    expect(telemetry.ptyInputAckUnmatched).toBe(1);
  });

  test("streams pty_paste chunks and clears pending request on pty_paste_ack", async () => {
    const manager = new WebSocketManager("ws://localhost:3000/ws");
    const ws = new MockWebSocket("ws://localhost:3000/ws");
    (manager as unknown as { ws: unknown }).ws = ws;

    const fallback = mock(async () => {});
    const payload = "x".repeat(10_000);
    const sent = manager.sendPtyPaste("session-paste", payload, { onDispatchError: fallback });
    expect(sent).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ws.sentMessages.length).toBeGreaterThan(1);

    const first = JSON.parse(String(ws.sentMessages[0])) as {
      op: string;
      requestId: string;
      chunkIndex: number;
      chunkCount: number;
    };
    const last = JSON.parse(String(ws.sentMessages[ws.sentMessages.length - 1])) as {
      requestId: string;
      chunkIndex: number;
      chunkCount: number;
    };

    expect(first.op).toBe("pty_paste");
    expect(first.chunkIndex).toBe(0);
    expect(last.chunkIndex).toBe(last.chunkCount - 1);
    expect(first.requestId).toBe(last.requestId);

    (manager as unknown as { handleMessage: (message: unknown) => void }).handleMessage({
      op: "pty_paste_ack",
      sessionId: "session-paste",
      requestId: first.requestId,
    });

    expect(pendingRequestCount(manager)).toBe(0);
    expect(fallback).not.toHaveBeenCalled();
  });

  test("invokes fallback on pty_paste_error", async () => {
    const manager = new WebSocketManager("ws://localhost:3000/ws");
    const ws = new MockWebSocket("ws://localhost:3000/ws");
    (manager as unknown as { ws: unknown }).ws = ws;

    const fallback = mock(async () => {});
    const sent = manager.sendPtyPaste("session-paste-error", "hello world", {
      onDispatchError: fallback,
    });
    expect(sent).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 0));
    const outbound = JSON.parse(String(ws.sentMessages[0])) as { requestId: string };
    (manager as unknown as { handleMessage: (message: unknown) => void }).handleMessage({
      op: "pty_paste_error",
      sessionId: "session-paste-error",
      requestId: outbound.requestId,
      error: "Failed to deliver PTY paste input",
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(pendingRequestCount(manager)).toBe(0);
  });

  test("an extended outage retries without replaying input or reopening a signed-out socket", () => {
    const manager = new WebSocketManager("ws://localhost:3000/ws");
    const state = manager as unknown as {
      ws: MockWebSocket & { onopen: () => void; onclose: () => void };
      reconnectTimeout: ReturnType<typeof setTimeout> | null;
    };
    try {
      manager.subscribe("sessions", () => {});
      manager.connect();
      state.ws.onopen();
      const unknown = mock(() => {});
      const resend = mock(() => {});
      expect(
        manager.sendPtyInput("abc", "draft", { onUnknown: unknown, onDispatchError: resend })
      ).toBe(true);
      for (let i = 1; i <= 30; i++) {
        state.ws.close();
        state.ws.onclose();
        expect(manager.getTelemetrySnapshot().reconnectAttempts).toBe(i);
        expect(state.reconnectTimeout).not.toBeNull();
        manager.retry();
        const socket = state.ws;
        manager.retry();
        expect(state.ws).toBe(socket);
        expect(state.reconnectTimeout).toBeNull();
      }
      state.ws.onopen();
      expect(manager.getTelemetrySnapshot().reconnectSuccesses).toBe(1);
      expect(manager.getTelemetrySnapshot().reconnectAttempts).toBe(0);
      const sent = state.ws.sentMessages.map((m) => JSON.parse(String(m)).op);
      expect(sent).toEqual(["hello", "subscribe"]);
      expect(unknown).toHaveBeenCalledTimes(1);
      expect(resend).not.toHaveBeenCalled();
      manager.close();
      manager.retry();
      expect(state.ws).toBeNull();
    } finally {
      manager.close();
    }
  });

  test("signing out cancels pending reconnects and gives a fresh login its own retry budget", () => {
    const manager = new WebSocketManager("ws://localhost:3000/ws");
    const state = manager as unknown as {
      ws: MockWebSocket & { onclose: () => void };
      reconnectTimeout: ReturnType<typeof setTimeout> | null;
    };
    try {
      manager.connect();
      const previous = state.ws;
      previous.close();
      previous.onclose();
      expect(manager.getTelemetrySnapshot().reconnectAttempts).toBe(1);
      expect(state.reconnectTimeout).not.toBeNull();
      manager.close();
      expect(state.reconnectTimeout).toBeNull();
      expect(manager.getTelemetrySnapshot().reconnectAttempts).toBe(0);
      manager.connect();
      previous.onclose();
      expect(state.ws).not.toBe(previous);
      expect(state.reconnectTimeout).toBeNull();
      state.ws.close();
      state.ws.onclose();
      expect(manager.getTelemetrySnapshot().reconnectAttempts).toBe(1);
    } finally {
      manager.close();
    }
  });

  test("connecting twice shares an opening socket and a late close cannot cancel new receipts", () => {
    const manager = new WebSocketManager("ws://localhost:3000/ws");
    const state = manager as unknown as { ws: MockWebSocket & { onclose: () => void } };
    manager.connect();
    const first = state.ws;
    first.readyState = MockWebSocket.CONNECTING;
    manager.connect();
    expect(state.ws).toBe(first);
    first.readyState = MockWebSocket.OPEN;
    const unknown = mock(() => {});
    expect(manager.sendPtyInput("s", "a", { onUnknown: unknown })).toBe(true);
    first.close();
    manager.connect();
    expect(unknown).toHaveBeenCalledTimes(1);
    expect(state.ws).not.toBe(first);
    const ack = mock(() => {});
    expect(manager.sendPtyKey("s", "enter", { onAcknowledged: ack })).toBe(true);
    const sent = JSON.parse(String(state.ws.sentMessages[0]));
    expect(sent.requestId).toBeTruthy();
    first.onclose();
    expect(pendingRequestCount(manager)).toBe(1);
    (manager as unknown as { handleMessage: (msg: unknown) => void }).handleMessage({
      op: "pty_key_ack",
      requestId: sent.requestId,
      sessionId: "s",
    });
    expect(ack).toHaveBeenCalledTimes(1);
    manager.close();
  });

  test("a stale error cannot consume the next operation in the same session", async () => {
    const manager = new WebSocketManager("ws://localhost:3000/ws");
    const ws = new MockWebSocket("ws://localhost:3000/ws");
    (manager as unknown as { ws: unknown }).ws = ws;
    const handler = manager as unknown as { handleMessage: (message: unknown) => void };
    const failed = mock(() => {});
    const ack = mock(() => {});
    expect(
      manager.sendPtyInput("s", "x", {
        requestId: "current",
        onDispatchError: failed,
        onAcknowledged: ack,
      })
    ).toBe(true);
    handler.handleMessage({ op: "pty_input_error", sessionId: "s", requestId: "expired" });
    await Bun.sleep(0);
    expect(failed).not.toHaveBeenCalled();
    expect(pendingRequestCount(manager)).toBe(1);
    handler.handleMessage({ op: "pty_input_ack", sessionId: "s", requestId: "current" });
    expect(ack).toHaveBeenCalledTimes(1);
    expect(pendingRequestCount(manager)).toBe(0);
    manager.close();
  });

  test("a paste preserves Unicode at the chunk boundary and waits for a matching receipt", async () => {
    const manager = new WebSocketManager("ws://localhost:3000/ws");
    const ws = new MockWebSocket("ws://localhost:3000/ws");
    (manager as unknown as { ws: unknown }).ws = ws;
    const handler = manager as unknown as { handleMessage: (message: unknown) => void };
    const data = `${"a".repeat(8191)}🫒tail`;
    const ack = mock(() => {});
    const unknown = mock(() => {});
    expect(
      manager.sendPtyPaste("s", data, {
        requestId: "paste",
        onAcknowledged: ack,
        onUnknown: unknown,
      })
    ).toBe(true);
    await Bun.sleep(0);
    expect(
      ws.sentMessages
        .map((frame) =>
          new TextDecoder().decode(new TextEncoder().encode(JSON.parse(String(frame)).data))
        )
        .join("")
    ).toBe(data);
    expect(ack).not.toHaveBeenCalled();
    handler.handleMessage({ op: "pty_paste_ack", sessionId: "other", requestId: "paste" });
    expect(ack).not.toHaveBeenCalled();
    handler.handleMessage({ op: "pty_paste_ack", sessionId: "s", requestId: "paste" });
    expect(ack).toHaveBeenCalledTimes(1);
    manager.close();
    expect(unknown).not.toHaveBeenCalled();
  });

  test("closing during backpressure cancels pending paste without replay on a new socket", async () => {
    const manager = new WebSocketManager("ws://localhost:3000/ws");
    const ws = new MockWebSocket("ws://localhost:3000/ws");
    Object.assign(ws, { bufferedAmount: 512 * 1024 });
    (manager as unknown as { ws: unknown }).ws = ws;
    const fallback = mock(() => {});
    const unknown = mock(() => {});
    expect(
      manager.sendPtyPaste("s", "a".repeat(12345), {
        onUnknown: unknown,
        onDispatchError: fallback,
      })
    ).toBe(true);
    await Bun.sleep(0);
    manager.close();
    const replacement = new MockWebSocket("ws://localhost:3000/ws");
    (manager as unknown as { ws: unknown }).ws = replacement;
    await Bun.sleep(15);
    expect(unknown).toHaveBeenCalledTimes(1);
    expect(fallback).not.toHaveBeenCalled();
    expect(pendingRequestCount(manager)).toBe(0);
    expect(ws.sentMessages).toHaveLength(0);
    expect(replacement.sentMessages).toHaveLength(0);
    manager.close();
  });

  test("disables pty_paste send when server does not negotiate support", () => {
    const manager = new WebSocketManager("ws://localhost:3000/ws");
    const ws = new MockWebSocket("ws://localhost:3000/ws");
    (
      manager as unknown as {
        ws: unknown;
        serverHelloAcknowledged: boolean;
        serverNegotiatedPtyPaste: boolean;
      }
    ).ws = ws;
    (
      manager as unknown as {
        ws: unknown;
        serverHelloAcknowledged: boolean;
        serverNegotiatedPtyPaste: boolean;
      }
    ).serverHelloAcknowledged = true;
    (
      manager as unknown as {
        ws: unknown;
        serverHelloAcknowledged: boolean;
        serverNegotiatedPtyPaste: boolean;
      }
    ).serverNegotiatedPtyPaste = false;

    const sent = manager.sendPtyPaste("session-unsupported", "hello");
    expect(sent).toBe(false);
    expect(ws.sentMessages).toHaveLength(0);
  });
});
