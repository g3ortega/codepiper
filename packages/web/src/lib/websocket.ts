/**
 * WebSocket manager for real-time updates
 */

import { isRecord } from "@codepiper/core/src/isRecord";
import type { WsPayloadForTopic, WsTopic } from "@/types/websocket";
import { isWsSessionPtyTopic, isWsTopic } from "@/types/websocket";

interface WebSocketMessage {
  topic: string;
  [key: string]: unknown; // Allow any additional fields (type, data, session, etc.)
}

interface WebSocketControlMessage {
  op: string;
  [key: string]: unknown;
}

export const WS_PROTOCOL_VERSION = 1;
const WS_CLIENT_PTY_PATCH_ENABLED = import.meta.env.VITE_CODEPIPER_WS_PTY_PATCH === "1";
const WS_CLIENT_PTY_PASTE_ENABLED = import.meta.env.VITE_CODEPIPER_WS_PTY_PASTE !== "0";
const WS_TEXT_ENCODER = new TextEncoder();

type MessageHandler<TPayload> = (data: TPayload) => void;
type ConnectionStateHandler = (connected: boolean) => void;
type SubscribeOptions = {
  /** Return last applied PTY seq so server can replay missed frames on reconnect. */
  getReplayCursor?: () => number | undefined;
};

type InputOperation = "pty_input" | "pty_key" | "pty_paste";
type InputFailureHandler = () => Promise<void> | void;

interface InputErrorControlMessage extends WebSocketControlMessage {
  op: "pty_input_error" | "pty_key_error" | "pty_paste_error";
  sessionId: string;
  requestId?: string;
  error?: string;
}

interface InputAckControlMessage extends WebSocketControlMessage {
  op: "pty_input_ack" | "pty_key_ack" | "pty_paste_ack";
  sessionId: string;
  requestId: string;
}

interface PendingInputRequest {
  op: InputOperation;
  sessionId: string;
  onError: InputFailureHandler;
  onAcknowledged?: () => void;
  onUnknown?: () => void;
  timeout: ReturnType<typeof setTimeout>;
}

type SendInputOptions = {
  onDispatchError?: InputFailureHandler;
  onAcknowledged?: () => void;
  onUnknown?: () => void;
  requestId?: string;
};

const WS_INPUT_REQUEST_TTL_MS = 30_000;
const WS_PTY_PASTE_CHUNK_CHARS = 8192;
const WS_PTY_PASTE_MAX_CHUNKS = 512;
const WS_PTY_PASTE_MAX_BYTES = 2 * 1024 * 1024;
const WS_PTY_PASTE_BUFFERED_AMOUNT_LIMIT = 256 * 1024;
const WS_PTY_PASTE_BUFFER_WAIT_MS = 8;
const WS_PTY_PASTE_MAX_BUFFER_WAITS = 80;
let wsInputRequestSequence = 0;

const inputCounts = () => ({ pty_input: 0, pty_key: 0, pty_paste: 0 });

export class WebSocketManager {
  private ws: WebSocket | null = null;
  private url: string;
  private subscribers = new Map<WsTopic, Set<MessageHandler<unknown>>>();
  private subscriptionOptions = new Map<WsTopic, SubscribeOptions | undefined>();
  private connectionStateHandlers = new Set<ConnectionStateHandler>();
  private reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private isIntentionallyClosed = false;
  private connected = false;
  private pendingInputRequests = new Map<string, PendingInputRequest>();
  private pendingPasteSends = new Map<string, Promise<void>>();
  private serverHelloAcknowledged = false;
  private serverNegotiatedPtyPaste = false;
  private telemetry = {
    parseErrors: 0,
    sent: inputCounts(),
    acks: inputCounts(),
    errors: inputCounts(),
    fallbacks: inputCounts(),
  };

  constructor(url: string) {
    this.url = url;
  }

  connect(): void {
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    if (this.reconnectTimeout !== null) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    // A reconnect can start before the previous socket's close event arrives.
    if (this.ws) {
      this.clearPendingInputRequests();
      this.pendingPasteSends.clear();
    }

    this.isIntentionallyClosed = false;

    try {
      const socket = new WebSocket(this.url);
      this.ws = socket;

      this.ws.onopen = () => {
        if (this.ws !== socket) return;
        this.serverHelloAcknowledged = false;
        this.serverNegotiatedPtyPaste = false;
        this.reconnectAttempts = 0;
        this.setConnectedState(true);
        this.sendHello();

        for (const topic of this.subscribers.keys()) {
          this.sendSubscribe(topic, this.subscriptionOptions.get(topic));
        }
      };

      this.ws.onmessage = (event) => {
        if (this.ws !== socket) return;
        try {
          this.handleMessage(JSON.parse(event.data));
        } catch (error) {
          this.telemetry.parseErrors += 1;
          console.error("[WebSocket] Failed to parse message:", error);
        }
      };

      this.ws.onclose = () => {
        if (this.ws !== socket) return;
        this.clearPendingInputRequests();
        this.pendingPasteSends.clear();
        this.setConnectedState(false);

        this.scheduleReconnect();
      };
    } catch {
      this.setConnectedState(false);
      this.scheduleReconnect();
    }
  }

  retry(): void {
    if (!this.isIntentionallyClosed) this.connect();
  }

  private scheduleReconnect(): void {
    if (this.isIntentionallyClosed || this.reconnectTimeout !== null) return;
    // A machine waking up can bring several dashboards back at once.
    const ceiling = Math.min(1000 * 2 ** Math.min(this.reconnectAttempts, 5), 30_000);
    const delay = Math.round(ceiling * (0.8 + Math.random() * 0.2));
    this.reconnectAttempts++;
    this.reconnectTimeout = setTimeout(() => {
      this.reconnectTimeout = null;
      this.retry();
    }, delay);
  }

  private handleMessage(message: unknown): void {
    if (isWebSocketControlMessage(message) && !("topic" in message)) {
      this.handleControlMessage(message);
      return;
    }

    if (!isWebSocketMessage(message)) {
      console.error("[WebSocket] Invalid message payload shape");
      return;
    }

    if (!isWsTopic(message.topic)) {
      console.warn(`[WebSocket] Ignoring message for invalid topic: ${message.topic}`);
      return;
    }

    const handlers = this.subscribers.get(message.topic);
    if (handlers) {
      // Pass the full message object (excluding topic) to handlers
      // This allows handlers to access type, data, session, etc.
      const { topic, ...payload } = message;

      for (const handler of handlers) {
        try {
          handler(payload);
        } catch (error) {
          console.error(`[WebSocket] Error in handler for ${message.topic}:`, error);
        }
      }
    }
  }

  private handleControlMessage(message: WebSocketControlMessage): void {
    if (message.op === "hello_ack") {
      this.serverHelloAcknowledged = true;
      const version = message.version;
      if (typeof version === "number" && version !== WS_PROTOCOL_VERSION) {
        console.warn(
          `[WebSocket] Protocol mismatch: client=${WS_PROTOCOL_VERSION}, server=${version}`
        );
      }

      if (isRecord(message.features)) {
        this.serverNegotiatedPtyPaste = message.features.ptyPaste === true;
      }
      if (isRecord(message.negotiated) && "ptyPaste" in message.negotiated) {
        this.serverNegotiatedPtyPaste = message.negotiated.ptyPaste === true;
      }
      return;
    }

    if (
      message.op === "pty_input_ack" ||
      message.op === "pty_key_ack" ||
      message.op === "pty_paste_ack"
    ) {
      this.handleInputAckControlMessage(message as InputAckControlMessage);
      return;
    }

    if (
      message.op === "pty_input_error" ||
      message.op === "pty_key_error" ||
      message.op === "pty_paste_error"
    ) {
      this.handleInputErrorControlMessage(message as InputErrorControlMessage);
    }
  }

  private sendHello(): void {
    if (this.ws?.readyState !== WebSocket.OPEN) {
      return;
    }

    this.ws.send(
      JSON.stringify({
        op: "hello",
        version: WS_PROTOCOL_VERSION,
        supports: {
          ptyPatch: WS_CLIENT_PTY_PATCH_ENABLED,
          ptyPaste: WS_CLIENT_PTY_PASTE_ENABLED,
        },
      })
    );
  }

  private sendSubscribe(topic: WsTopic, options?: SubscribeOptions): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      const payload: Record<string, unknown> = { op: "subscribe", topic };
      const replayCursor = options?.getReplayCursor?.();
      if (
        isWsSessionPtyTopic(topic) &&
        typeof replayCursor === "number" &&
        Number.isInteger(replayCursor) &&
        replayCursor >= 0
      ) {
        payload.sinceSeq = replayCursor;
      }
      this.ws.send(JSON.stringify(payload));
    }
  }

  private sendUnsubscribe(topic: WsTopic): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ op: "unsubscribe", topic }));
    }
  }

  sendPtyInput(sessionId: string, data: string, options?: SendInputOptions): boolean {
    if (!(sessionId && data)) {
      return false;
    }

    return this.sendInputOperation("pty_input", sessionId, { data }, options);
  }

  sendPtyKey(sessionId: string, key: string, options?: SendInputOptions): boolean {
    if (!(sessionId && key)) {
      return false;
    }

    return this.sendInputOperation("pty_key", sessionId, { key }, options);
  }

  sendPtyPaste(sessionId: string, data: string, options?: SendInputOptions): boolean {
    if (!(sessionId && data)) {
      return false;
    }
    if (!WS_CLIENT_PTY_PASTE_ENABLED) {
      return false;
    }
    if (this.serverHelloAcknowledged && !this.serverNegotiatedPtyPaste) {
      return false;
    }
    if (this.ws?.readyState !== WebSocket.OPEN) {
      return false;
    }

    const chunks = splitIntoPasteChunks(data);
    if (!chunks || chunks.length === 0) {
      return false;
    }

    const requestId = this.resolveInputRequestId({
      requestId: options?.requestId,
      // pty_paste needs a request id for multi-chunk assembly and ack correlation.
      onDispatchError: options?.onDispatchError ?? (() => undefined),
    });
    if (!requestId) {
      return false;
    }

    const onDispatchError: InputFailureHandler = options?.onDispatchError ?? (() => undefined);
    this.registerPendingInputRequest("pty_paste", sessionId, requestId, onDispatchError, options);
    this.enqueuePtyPasteSend(sessionId, requestId, chunks, onDispatchError);
    return true;
  }

  subscribe<TTopic extends WsTopic>(
    topic: TTopic,
    handler: MessageHandler<WsPayloadForTopic<TTopic>>,
    options?: SubscribeOptions
  ): () => void {
    if (!this.subscribers.has(topic)) {
      this.subscribers.set(topic, new Set<MessageHandler<unknown>>());
      this.subscriptionOptions.set(topic, options);
      this.sendSubscribe(topic, options);
    } else if (options) {
      this.subscriptionOptions.set(topic, options);
    }

    const rawHandler = handler as MessageHandler<unknown>;
    this.subscribers.get(topic)?.add(rawHandler);

    // Return unsubscribe function
    return () => {
      const handlers = this.subscribers.get(topic);
      if (handlers) {
        handlers.delete(rawHandler);

        // If no more handlers, unsubscribe from topic
        if (handlers.size === 0) {
          this.subscribers.delete(topic);
          this.subscriptionOptions.delete(topic);
          this.sendUnsubscribe(topic);
        }
      }
    };
  }

  close(): void {
    this.isIntentionallyClosed = true;
    this.reconnectAttempts = 0;

    if (this.reconnectTimeout !== null) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }

    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.setConnectedState(false);
    this.serverHelloAcknowledged = false;
    this.serverNegotiatedPtyPaste = false;
    this.clearPendingInputRequests();
    this.pendingPasteSends.clear();

    this.subscribers.clear();
    this.subscriptionOptions.clear();
  }

  isConnected(): boolean {
    return this.connected;
  }

  getTelemetrySnapshot() {
    return {
      connected: this.connected,
      reconnectAttempts: this.reconnectAttempts,
      ...this.telemetry,
    };
  }

  getSessionInputQueueDepth(sessionId: string): {
    pendingInputRequests: number;
    hasPendingPasteQueue: boolean;
  } {
    let pendingInputRequests = 0;
    for (const pending of this.pendingInputRequests.values()) {
      if (pending.sessionId === sessionId) {
        pendingInputRequests += 1;
      }
    }
    return {
      pendingInputRequests,
      hasPendingPasteQueue: this.pendingPasteSends.has(sessionId),
    };
  }

  onConnectionChange(handler: ConnectionStateHandler): () => void {
    this.connectionStateHandlers.add(handler);
    return () => {
      this.connectionStateHandlers.delete(handler);
    };
  }

  private setConnectedState(connected: boolean): void {
    if (this.connected === connected) {
      return;
    }

    this.connected = connected;
    for (const handler of this.connectionStateHandlers) {
      try {
        handler(connected);
      } catch (error) {
        console.error("[WebSocket] Error in connection state handler:", error);
      }
    }
  }

  private handleInputAckControlMessage(message: InputAckControlMessage): void {
    const op = message.op.replace("_ack", "") as InputOperation;
    this.telemetry.acks[op] += 1;

    if (typeof message.sessionId !== "string" || !message.sessionId) {
      console.warn(`[WebSocket] Ignoring ${message.op} with invalid sessionId`);
      return;
    }
    if (typeof message.requestId !== "string" || !message.requestId) {
      console.warn(`[WebSocket] Ignoring ${message.op} with invalid requestId`);
      return;
    }

    const pending = this.pendingInputRequests.get(message.requestId);
    if (!pending || pending.op !== op || pending.sessionId !== message.sessionId) {
      console.warn(
        `[WebSocket] Received unmatched ${message.op} for session ${message.sessionId}`,
        { requestId: message.requestId }
      );
      return;
    }

    this.takePendingInputRequest(message.requestId)?.onAcknowledged?.();
  }

  private handleInputErrorControlMessage(message: InputErrorControlMessage): void {
    const op = message.op.replace("_error", "") as InputOperation;
    this.telemetry.errors[op] += 1;

    if (typeof message.sessionId !== "string" || !message.sessionId) {
      console.warn(`[WebSocket] Ignoring ${message.op} with invalid sessionId`);
      return;
    }

    const requestId =
      typeof message.requestId === "string" && message.requestId ? message.requestId : undefined;
    let pending =
      requestId && this.pendingInputRequests.has(requestId)
        ? this.pendingInputRequests.get(requestId)
        : undefined;
    if (requestId && pending && pending.op === op && pending.sessionId === message.sessionId) {
      this.takePendingInputRequest(requestId);
    } else if (requestId) {
      pending = undefined;
    }

    // Compatibility path: older daemon versions may not echo requestId.
    if (!(pending || requestId)) {
      pending = this.takeFirstPendingInputRequest(op, message.sessionId);
    }

    if (!pending || pending.op !== op || pending.sessionId !== message.sessionId) {
      console.warn(
        `[WebSocket] Received unmatched ${message.op} for session ${message.sessionId}`,
        requestId ? { requestId } : undefined
      );
      return;
    }

    this.telemetry.fallbacks[op] += 1;
    void Promise.resolve(pending.onError()).catch((error) => {
      console.error(`[WebSocket] ${message.op} fallback failed:`, error);
    });
  }

  private sendInputOperation(
    op: InputOperation,
    sessionId: string,
    payload: { data?: string; key?: string },
    options?: SendInputOptions
  ): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) {
      return false;
    }

    const requestId = this.resolveInputRequestId(options);
    if (
      requestId &&
      options &&
      (options.onDispatchError || options.onAcknowledged || options.onUnknown)
    ) {
      this.registerPendingInputRequest(
        op,
        sessionId,
        requestId,
        options.onDispatchError ?? (() => undefined),
        options
      );
    }

    try {
      this.ws.send(
        JSON.stringify({
          op,
          sessionId,
          ...payload,
          ...(requestId ? { requestId } : {}),
        })
      );
      this.telemetry.sent[op] += 1;
      return true;
    } catch (error) {
      if (requestId) {
        this.takePendingInputRequest(requestId);
      }
      console.error(`[WebSocket] Failed to send ${op}:`, error);
      return false;
    }
  }

  private resolveInputRequestId(options?: SendInputOptions): string | undefined {
    const provided = options?.requestId;
    if (typeof provided === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(provided)) {
      return provided;
    }
    if (!(options?.onDispatchError || options?.onAcknowledged || options?.onUnknown)) {
      return undefined;
    }
    wsInputRequestSequence = (wsInputRequestSequence + 1) % Number.MAX_SAFE_INTEGER;
    return `wr${Date.now().toString(36)}_${wsInputRequestSequence.toString(36)}`;
  }

  private registerPendingInputRequest(
    op: InputOperation,
    sessionId: string,
    requestId: string,
    onError: InputFailureHandler,
    options?: SendInputOptions
  ): void {
    const existing = this.pendingInputRequests.get(requestId);
    if (existing) {
      clearTimeout(existing.timeout);
      existing.onUnknown?.();
    }
    const timeout = setTimeout(() => {
      this.takePendingInputRequest(requestId)?.onUnknown?.();
    }, WS_INPUT_REQUEST_TTL_MS);
    this.pendingInputRequests.set(requestId, {
      op,
      sessionId,
      onError,
      onAcknowledged: options?.onAcknowledged,
      onUnknown: options?.onUnknown,
      timeout,
    });
  }

  private takePendingInputRequest(requestId: string): PendingInputRequest | undefined {
    const pending = this.pendingInputRequests.get(requestId);
    if (!pending) {
      return undefined;
    }
    clearTimeout(pending.timeout);
    this.pendingInputRequests.delete(requestId);
    return pending;
  }

  private takeFirstPendingInputRequest(
    op: InputOperation,
    sessionId: string
  ): PendingInputRequest | undefined {
    for (const [requestId, pending] of this.pendingInputRequests.entries()) {
      if (pending.op === op && pending.sessionId === sessionId) {
        return this.takePendingInputRequest(requestId);
      }
    }
    return undefined;
  }

  private clearPendingInputRequests(): void {
    for (const pending of this.pendingInputRequests.values()) {
      clearTimeout(pending.timeout);
      pending.onUnknown?.();
    }
    this.pendingInputRequests.clear();
  }

  private enqueuePtyPasteSend(
    sessionId: string,
    requestId: string,
    chunks: string[],
    onDispatchError: InputFailureHandler
  ): void {
    const socket = this.ws;
    const previous = this.pendingPasteSends.get(sessionId) ?? Promise.resolve();
    const queued = previous
      .catch(() => undefined)
      .then(async () => {
        if (!socket || socket !== this.ws) throw new Error("Paste connection changed");
        await this.sendPtyPasteChunks(sessionId, requestId, chunks, socket);
      })
      .catch((error) => {
        if (!this.takePendingInputRequest(requestId)) return;
        this.telemetry.fallbacks.pty_paste += 1;
        console.error("[WebSocket] Failed to send pty_paste:", error);
        return Promise.resolve(onDispatchError()).catch((fallbackError) => {
          console.error("[WebSocket] pty_paste fallback failed:", fallbackError);
        });
      });

    const tracked = queued.finally(() => {
      if (this.pendingPasteSends.get(sessionId) === tracked) {
        this.pendingPasteSends.delete(sessionId);
      }
    });
    this.pendingPasteSends.set(sessionId, tracked);
  }

  private async sendPtyPasteChunks(
    sessionId: string,
    requestId: string,
    chunks: string[],
    socket: WebSocket
  ): Promise<void> {
    for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex += 1) {
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        throw new Error("WebSocket is not connected");
      }

      await this.waitForPasteBufferDrain(ws);
      if (socket !== this.ws || !this.pendingInputRequests.has(requestId)) return;

      ws.send(
        JSON.stringify({
          op: "pty_paste",
          sessionId,
          requestId,
          chunkIndex,
          chunkCount: chunks.length,
          data: chunks[chunkIndex],
        })
      );
      this.telemetry.sent.pty_paste += 1;
    }
  }

  private async waitForPasteBufferDrain(ws: WebSocket): Promise<void> {
    let waits = 0;
    while (
      ws.readyState === WebSocket.OPEN &&
      ws.bufferedAmount > WS_PTY_PASTE_BUFFERED_AMOUNT_LIMIT &&
      waits < WS_PTY_PASTE_MAX_BUFFER_WAITS
    ) {
      waits += 1;
      await new Promise((resolve) => setTimeout(resolve, WS_PTY_PASTE_BUFFER_WAIT_MS));
    }

    if (ws.readyState !== WebSocket.OPEN) {
      throw new Error("WebSocket disconnected while streaming paste");
    }
    if (ws.bufferedAmount > WS_PTY_PASTE_BUFFERED_AMOUNT_LIMIT)
      throw new Error("Paste buffer did not drain");
  }
}

function isWebSocketMessage(value: unknown): value is WebSocketMessage {
  return isRecord(value) && typeof value.topic === "string";
}

function isWebSocketControlMessage(value: unknown): value is WebSocketControlMessage {
  return isRecord(value) && typeof value.op === "string";
}

function splitIntoPasteChunks(data: string): string[] | null {
  if (!data) {
    return [];
  }

  if (WS_TEXT_ENCODER.encode(data).byteLength > WS_PTY_PASTE_MAX_BYTES) {
    return null;
  }

  if (data.length > WS_PTY_PASTE_CHUNK_CHARS * WS_PTY_PASTE_MAX_CHUNKS) {
    return null;
  }

  const chunks: string[] = [];
  for (let i = 0; i < data.length; ) {
    let end = Math.min(i + WS_PTY_PASTE_CHUNK_CHARS, data.length);
    const last = data.charCodeAt(end - 1);
    if (end < data.length && last >= 0xd800 && last <= 0xdbff) end--;
    chunks.push(data.slice(i, end));
    i = end;
  }
  return chunks;
}

// Singleton instance - use relative path so Vite proxy handles it in dev,
// and production builds connect to the same host
const wsProtocol = window.location.protocol === "https:" ? "wss:" : "ws:";
const wsUrl = `${wsProtocol}//${window.location.host}/ws`;
export const websocketManager = new WebSocketManager(wsUrl);
