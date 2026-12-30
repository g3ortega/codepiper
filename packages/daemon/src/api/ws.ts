/**
 * WebSocket streaming support for real-time event delivery
 */

import type { ServerWebSocket } from "bun";
import { isRecord, type ProviderEvent } from "../../../core";
import type { TerminalCursor } from "../sessions/tmuxSession";
import { InputPolicyBlockedError } from "./inputPolicy";

export interface WSMessage {
  op: string;
  topic?: string;
  [key: string]: unknown;
}

type SessionEventsTopic = `session:${string}:events`;
type SessionPtyTopic = `session:${string}:pty`;
type SessionsTopic = "sessions";
type NotificationsTopic = "notifications";
type WSTopic = SessionEventsTopic | SessionPtyTopic | SessionsTopic | NotificationsTopic;

interface PtyOutputMessage {
  topic: SessionPtyTopic;
  type: "pty_output";
  data: string;
  seq: number;
  cursor?: TerminalCursor;
}

interface PtyPatchMessage {
  topic: SessionPtyTopic;
  type: "pty_patch";
  baseSeq: number;
  seq: number;
  start: number;
  deleteCount: number;
  data: string;
  cursor?: TerminalCursor;
}

interface SessionEventsMessage {
  topic: SessionEventsTopic;
  data: ProviderEvent | Record<string, unknown>;
}

interface HelloAckMessage {
  op: "hello_ack";
  version: number;
  features: {
    ptyReplay: boolean;
    ptyPatch: boolean;
    ptyPaste: boolean;
  };
  negotiated: {
    ptyPatch: boolean;
    ptyPaste: boolean;
  };
}

type SessionsMessage = {
  topic: SessionsTopic;
} & Record<string, unknown>;

interface NotificationsMessage {
  topic: NotificationsTopic;
  type: "notification_created" | "notification_read" | "notification_counts_updated";
  data: Record<string, unknown>;
}

type OutboundWSMessage = SessionEventsMessage | SessionsMessage | NotificationsMessage;
type InputOperation = "pty_input" | "pty_key" | "pty_paste";
type DisconnectReason =
  "client_disconnect" | "rate_limit" | "backpressure" | "drop" | "send_error" | "shutdown";

interface WsTransportTelemetryCounters {
  totalConnectionsAccepted: number;
  totalConnectionsDisconnected: number;
  disconnectReasons: Record<DisconnectReason, number>;
  inboundMessages: number;
  rateLimitedMessages: number;
  rateLimitedControlMessages: number;
  rateLimitedPtyInputMessages: number;
  rateLimitedPtyKeyMessages: number;
  rateLimitedPtyPasteMessages: number;
  subscribeOps: number;
  unsubscribeOps: number;
  ptyInputOps: number;
  ptyKeyOps: number;
  ptyPasteOps: number;
  ptyInputDispatchErrors: number;
  inputQueuePauses: number;
  inputQueueOverflows: number;
  helloOps: number;
  helloAckSent: number;
  ptyFramesBroadcast: number;
  ptyPatchFramesBroadcast: number;
  ptyBytesBroadcast: number;
  replayRequests: number;
  replayFramesSent: number;
  replayMisses: number;
  sendSuccess: number;
  sendBackpressureSignals: number;
  sendQueued: number;
  sendQueueFlushes: number;
  sendQueueOverflows: number;
  sendDrops: number;
  sendErrors: number;
}

export interface WsTransportTelemetrySnapshot extends WsTransportTelemetryCounters {
  startedAt: number;
  uptimeMs: number;
  activeConnections: number;
}

export const MAX_WS_MESSAGE_BYTES = 64 * 1024; // 64KB
export const WS_PROTOCOL_VERSION = 1;
export const WS_RATE_WINDOW_MS = 10_000; // 10 seconds
export const WS_MAX_CONTROL_MESSAGES_PER_WINDOW = 120;
export const WS_MAX_PTY_INPUT_MESSAGES_PER_WINDOW = 600;
export const WS_MAX_PTY_KEY_MESSAGES_PER_WINDOW = 2000;
export const WS_MAX_PTY_PASTE_MESSAGES_PER_WINDOW = 600;
export const WS_MAX_PTY_PASTE_CHUNKS = 512;
export const WS_MAX_PTY_PASTE_BYTES = 2 * 1024 * 1024;
export const WS_MAX_ACTIVE_PASTE_ASSEMBLIES_PER_CLIENT = 8;
export const WS_PTY_PASTE_ASSEMBLY_TTL_MS = 30_000;
export const WS_MAX_SUBSCRIPTIONS = 200;
export const WS_INPUT_PAUSE_COUNT = 32;
const WS_INPUT_PAUSE_BYTES = 256 * 1024;
const WS_INPUT_PAUSE_TIMEOUT_MS = 30_000;
// Bun may deliver messages it already decoded before pause() took effect.
export const WS_MAX_PENDING_INPUTS = 2048;
export const WS_MAX_PENDING_INPUT_BYTES = 4 * 1024 * 1024;
export const WS_MAX_CONSECUTIVE_BACKPRESSURE = 8;
export const WS_MAX_PENDING_OUTBOUND_MESSAGES = 256;
export const WS_MAX_PENDING_OUTBOUND_BYTES = 2 * 1024 * 1024;
const WS_PTY_PATCH_ENABLED = process.env.CODEPIPER_WS_PTY_PATCH === "1";
const WS_PTY_PASTE_ENABLED = process.env.CODEPIPER_WS_PTY_PASTE !== "0";

/** Each operation with a row of its own counts apart. All others share "control". */
const RATE_LIMITS = {
  control: { max: WS_MAX_CONTROL_MESSAGES_PER_WINDOW, counter: "rateLimitedControlMessages" },
  pty_input: {
    max: WS_MAX_PTY_INPUT_MESSAGES_PER_WINDOW,
    counter: "rateLimitedPtyInputMessages",
  },
  pty_key: { max: WS_MAX_PTY_KEY_MESSAGES_PER_WINDOW, counter: "rateLimitedPtyKeyMessages" },
  pty_paste: {
    max: WS_MAX_PTY_PASTE_MESSAGES_PER_WINDOW,
    counter: "rateLimitedPtyPasteMessages",
  },
} as const;
type InboundRateClass = keyof typeof RATE_LIMITS;

function emptyRateWindow(): Record<InboundRateClass, number> {
  return { control: 0, pty_input: 0, pty_key: 0, pty_paste: 0 };
}

const TOPIC = /^(?:session:[a-zA-Z0-9-]+:(?:events|pty)|sessions|notifications)$/;

/**
 * Parse and validate incoming WS message with size guard.
 */
export function parseWsMessage(raw: string | Buffer): WSMessage {
  const size = typeof raw === "string" ? Buffer.byteLength(raw, "utf-8") : raw.byteLength;
  if (size > MAX_WS_MESSAGE_BYTES) {
    throw new Error(`WebSocket message too large (max ${MAX_WS_MESSAGE_BYTES} bytes)`);
  }

  const text = typeof raw === "string" ? raw : raw.toString("utf-8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Invalid JSON message");
  }

  if (!isRecord(parsed)) {
    throw new Error("Invalid message: expected JSON object");
  }

  return parsed as WSMessage;
}

function readInteger(value: unknown, field: string, min: 0 | 1): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min) {
    const kind = min === 0 ? "non-negative" : "positive";
    throw new Error(`Invalid message: '${field}' must be a ${kind} integer`);
  }
  return value;
}

function readText(value: unknown, field: string, maxLength = Infinity): string {
  if (typeof value !== "string") {
    throw new Error(`Invalid message: '${field}' must be a string`);
  }
  if (!value) {
    throw new Error(`Invalid message: '${field}' must not be empty`);
  }
  if (value.length > maxLength) {
    throw new Error(`Invalid message: '${field}' exceeds max length`);
  }
  return value;
}

function readTopic(value: unknown): WSTopic {
  if (typeof value !== "string" || !value) {
    throw new Error("Invalid message: missing 'topic' field");
  }
  if (!TOPIC.test(value)) {
    throw new Error(`Invalid topic format: ${value}`);
  }
  return value as WSTopic;
}

function readSessionId(value: unknown): string {
  if (typeof value !== "string" || !value) {
    throw new Error("Invalid message: 'sessionId' must be a non-empty string");
  }
  if (!/^[a-zA-Z0-9-]+$/.test(value)) {
    throw new Error("Invalid message: 'sessionId' format is invalid");
  }
  return value;
}

function readRequestId(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const requestId = readText(value, "requestId", 128);
  if (!/^[a-zA-Z0-9_-]+$/.test(requestId)) {
    throw new Error("Invalid message: 'requestId' format is invalid");
  }
  return requestId;
}

function readChunkCount(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value <= 0 ||
    value > WS_MAX_PTY_PASTE_CHUNKS
  ) {
    throw new Error(
      `Invalid message: 'chunkCount' must be an integer between 1 and ${WS_MAX_PTY_PASTE_CHUNKS}`
    );
  }
  return value;
}

interface ClientState {
  ws: ServerWebSocket<unknown>;
  subscriptions: Set<WSTopic>;
  ptyBaseSequences: Map<WSTopic, number>;
  /** Ends the full-speed reading of each terminal that this client shows. */
  watches: Map<WSTopic, () => void>;
  rateWindowStartedAt: number;
  messagesInWindow: Record<InboundRateClass, number>;
  consecutiveBackpressure: number;
  supportsPtyPatch: boolean;
  supportsPtyPaste: boolean;
  backpressureActive: boolean;
  pendingOutbound: Array<{
    payload: string;
    bytes: number;
    liveTopic?: SessionPtyTopic;
  }>;
  pendingOutboundBytes: number;
  pasteAssemblies: Map<string, PendingPasteAssembly>;
  pendingInputs: Set<PendingInput>;
  pendingInputBytes: number;
  inputPauseTimer?: Timer;
}

interface PendingInput {
  client: ClientState;
  op: InputOperation;
  sessionId: string;
  requestId?: string;
  value: string;
  bytes: number;
}

interface PendingPasteAssembly {
  sessionId: string;
  chunkCount: number;
  nextChunkIndex: number;
  chunks: string[];
  totalBytes: number;
  startedAt: number;
}

interface WebSocketManagerOptions {
  enablePtyPatch?: boolean;
  enablePtyPaste?: boolean;
  onPtyInput?: (sessionId: string, data: string) => Promise<void> | void;
  onPtyKey?: (sessionId: string, key: string) => Promise<void> | void;
  watchTerminal?: (sessionId: string) => () => void;
}

/**
 * WebSocket manager for handling client connections and event broadcasting
 */
export class WebSocketManager {
  private clients = new Map<ServerWebSocket<unknown>, ClientState>();
  private inputsBySession = new Map<string, Set<PendingInput>>();
  private ptyLastFrameBySession = new Map<string, PtyOutputMessage>();
  private readonly enablePtyPatch: boolean;
  private readonly enablePtyPaste: boolean;
  private readonly onPtyInput?: (sessionId: string, data: string) => Promise<void> | void;
  private readonly onPtyKey?: (sessionId: string, key: string) => Promise<void> | void;
  private readonly watchTerminal?: (sessionId: string) => () => void;
  private telemetryStartedAt = Date.now();
  private telemetry: WsTransportTelemetryCounters = {
    totalConnectionsAccepted: 0,
    totalConnectionsDisconnected: 0,
    disconnectReasons: {
      client_disconnect: 0,
      rate_limit: 0,
      backpressure: 0,
      drop: 0,
      send_error: 0,
      shutdown: 0,
    },
    inboundMessages: 0,
    rateLimitedMessages: 0,
    rateLimitedControlMessages: 0,
    rateLimitedPtyInputMessages: 0,
    rateLimitedPtyKeyMessages: 0,
    rateLimitedPtyPasteMessages: 0,
    subscribeOps: 0,
    unsubscribeOps: 0,
    ptyInputOps: 0,
    ptyKeyOps: 0,
    ptyPasteOps: 0,
    ptyInputDispatchErrors: 0,
    inputQueuePauses: 0,
    inputQueueOverflows: 0,
    helloOps: 0,
    helloAckSent: 0,
    ptyFramesBroadcast: 0,
    ptyPatchFramesBroadcast: 0,
    ptyBytesBroadcast: 0,
    replayRequests: 0,
    replayFramesSent: 0,
    replayMisses: 0,
    sendSuccess: 0,
    sendBackpressureSignals: 0,
    sendQueued: 0,
    sendQueueFlushes: 0,
    sendQueueOverflows: 0,
    sendDrops: 0,
    sendErrors: 0,
  };
  private eventBusUnsubscribes: Array<() => void>;
  private isShutdown = false;

  constructor(eventBus: EventBusSubscriber, options: WebSocketManagerOptions = {}) {
    this.enablePtyPatch = options.enablePtyPatch ?? WS_PTY_PATCH_ENABLED;
    this.enablePtyPaste = options.enablePtyPaste ?? WS_PTY_PASTE_ENABLED;
    this.onPtyInput = options.onPtyInput;
    this.onPtyKey = options.onPtyKey;
    this.watchTerminal = options.watchTerminal;
    this.eventBusUnsubscribes = [
      eventBus.on("session:event", (event) => {
        const providerEvent = event as ProviderEvent;
        this.broadcastSessionEvent(providerEvent.sessionId, providerEvent);
      }),
      eventBus.on("notification:created", (event) => {
        this.handleNotificationEvent("notification_created", event);
      }),
      eventBus.on("notification:read", (event) => {
        this.handleNotificationEvent("notification_read", event);
      }),
      eventBus.on("notification:counts_updated", (event) => {
        this.handleNotificationEvent("notification_counts_updated", event);
      }),
    ];
  }

  handleConnection(ws: ServerWebSocket<unknown>): void {
    if (this.isShutdown) {
      ws.close();
      return;
    }

    this.clients.set(ws, {
      ws,
      subscriptions: new Set(),
      ptyBaseSequences: new Map(),
      watches: new Map(),
      rateWindowStartedAt: Date.now(),
      messagesInWindow: emptyRateWindow(),
      consecutiveBackpressure: 0,
      supportsPtyPatch: false,
      supportsPtyPaste: false,
      backpressureActive: false,
      pendingOutbound: [],
      pendingOutboundBytes: 0,
      pasteAssemblies: new Map(),
      pendingInputs: new Set(),
      pendingInputBytes: 0,
    });
    this.telemetry.totalConnectionsAccepted += 1;
  }

  handleMessage(ws: ServerWebSocket<unknown>, message: WSMessage): void {
    if (this.isShutdown) {
      return;
    }

    const client = this.clients.get(ws);
    if (!client) {
      throw new Error("Client not found");
    }

    // Validate message structure
    if (typeof message !== "object" || typeof message.op !== "string" || !message.op) {
      throw new Error("Invalid message: missing 'op' field");
    }

    const op = message.op;
    const rateClass = Object.hasOwn(RATE_LIMITS, op) ? (op as InboundRateClass) : "control";
    this.telemetry.inboundMessages += 1;
    if (!this.consumeMessageQuota(client, rateClass)) {
      this.telemetry.rateLimitedMessages += 1;
      this.telemetry[RATE_LIMITS[rateClass].counter] += 1;
      this.removeClient(ws, "rate_limit", 1008, "Rate limit exceeded");
      throw new Error("WebSocket rate limit exceeded");
    }

    switch (op) {
      case "hello":
        this.handleHello(client, message);
        break;

      case "pty_input":
        this.handlePtyInput(client, message);
        break;

      case "pty_key":
        this.handlePtyKey(client, message);
        break;

      case "pty_paste":
        this.handlePtyPaste(client, message);
        break;

      case "subscribe": {
        const sinceSeq =
          message.sinceSeq === undefined ? undefined : readInteger(message.sinceSeq, "sinceSeq", 0);
        this.handleSubscribe(client, readTopic(message.topic), sinceSeq);
        break;
      }

      case "unsubscribe":
        this.handleUnsubscribe(client, readTopic(message.topic));
        break;

      default:
        throw new Error(`Unknown operation: ${op}`);
    }
  }

  handleDisconnect(ws: ServerWebSocket<unknown>): void {
    this.removeClient(ws, "client_disconnect");
  }

  /**
   * Flush queued outbound payloads when Bun notifies socket drain.
   */
  handleDrain(ws: ServerWebSocket<unknown>): void {
    const client = this.clients.get(ws);
    if (client?.ws.readyState !== 1) {
      return;
    }
    this.flushPendingOutbound(client);
  }

  broadcastPtyData(sessionId: string, output: string, cursor?: TerminalCursor): void {
    if (this.isShutdown) {
      return;
    }

    const topic = `session:${sessionId}:pty` as SessionPtyTopic;
    const previous = this.ptyLastFrameBySession.get(sessionId);
    const lastSeq = previous?.seq ?? 0;
    const frame: PtyOutputMessage = {
      topic,
      type: "pty_output",
      data: output,
      seq: lastSeq >= Number.MAX_SAFE_INTEGER ? 1 : lastSeq + 1,
      ...(cursor ? { cursor } : {}),
    };
    this.telemetry.ptyFramesBroadcast += 1;
    this.telemetry.ptyBytesBroadcast += Buffer.byteLength(output);
    this.ptyLastFrameBySession.set(sessionId, frame);
    this.broadcastPtyFrame(topic, frame, this.createPtyPatch(frame, previous));
  }

  clearPtySequence(sessionId: string): void {
    this.ptyLastFrameBySession.delete(sessionId);

    // A recovered session may reuse this ID. Do not deliver old keystrokes to it.
    const queue = this.inputsBySession.get(sessionId);
    this.inputsBySession.delete(sessionId);
    if (queue) {
      for (const input of queue) this.releaseInput(input);
      queue.clear();
    }
    for (const client of this.clients.values()) {
      client.ptyBaseSequences.delete(`session:${sessionId}:pty`);
      for (const [id, assembly] of client.pasteAssemblies) {
        if (assembly.sessionId === sessionId) client.pasteAssemblies.delete(id);
      }
    }
  }

  /**
   * Broadcast session state change to subscribers
   */
  broadcastSessionChange(message: Record<string, unknown>): void {
    if (this.isShutdown) {
      return;
    }

    const topic: SessionsTopic = "sessions";
    const wsMessage: SessionsMessage = {
      topic,
      ...message,
    };

    this.broadcastToTopic(topic, wsMessage);
  }

  broadcastSessionEvent(sessionId: string, event: SessionEventsMessage["data"]): void {
    if (this.isShutdown) return;

    const topic = `session:${sessionId}:events` as SessionEventsTopic;
    const message: SessionEventsMessage = { topic, data: event };
    this.broadcastToTopic(topic, message);
  }

  getConnectionCount(): number {
    return this.clients.size;
  }

  getSubscriptions(ws: ServerWebSocket<unknown>): string[] {
    const client = this.clients.get(ws);
    return client ? Array.from(client.subscriptions) : [];
  }

  getTelemetrySnapshot(now: number = Date.now()): WsTransportTelemetrySnapshot {
    return {
      startedAt: this.telemetryStartedAt,
      uptimeMs: Math.max(0, now - this.telemetryStartedAt),
      activeConnections: this.clients.size,
      ...this.telemetry,
      disconnectReasons: { ...this.telemetry.disconnectReasons },
    };
  }

  /**
   * Shutdown and clean up
   */
  shutdown(): void {
    this.isShutdown = true;
    this.ptyLastFrameBySession.clear();

    // Unsubscribe from event bus
    for (const unsubscribe of this.eventBusUnsubscribes) {
      unsubscribe();
    }
    this.eventBusUnsubscribes = [];

    // Close all connections
    for (const ws of this.clients.keys()) {
      this.removeClient(ws, "shutdown");
    }
    this.inputsBySession.clear();
  }

  /**
   * Handle hello operation: check the protocol version and settle the optional features.
   */
  private handleHello(client: ClientState, message: WSMessage): void {
    if (message.version !== undefined) {
      const version = readInteger(message.version, "version", 1);
      if (version !== WS_PROTOCOL_VERSION) {
        throw new Error(`Unsupported protocol version: ${version} (server=${WS_PROTOCOL_VERSION})`);
      }
    }
    const supports = isRecord(message.supports) ? message.supports : {};
    client.supportsPtyPatch = this.enablePtyPatch && supports.ptyPatch === true;
    client.supportsPtyPaste = this.enablePtyPaste && supports.ptyPaste === true;
    this.telemetry.helloOps += 1;

    const ack: HelloAckMessage = {
      op: "hello_ack",
      version: WS_PROTOCOL_VERSION,
      features: {
        ptyReplay: true,
        ptyPatch: this.enablePtyPatch,
        ptyPaste: this.enablePtyPaste,
      },
      negotiated: {
        ptyPatch: client.supportsPtyPatch,
        ptyPaste: client.supportsPtyPaste,
      },
    };

    if (this.sendToClient(client, JSON.stringify(ack))) this.telemetry.helloAckSent += 1;
  }

  /**
   * Handle live PTY text input operation.
   */
  private handlePtyInput(client: ClientState, message: WSMessage): void {
    if (!this.onPtyInput) {
      throw new Error("PTY input operation is not enabled");
    }

    const sessionId = readSessionId(message.sessionId);
    const data = readText(message.data, "data");
    const requestId = readRequestId(message.requestId);
    this.telemetry.ptyInputOps += 1;

    this.queueInput(client, "pty_input", sessionId, requestId, data);
  }

  /**
   * Handle live PTY key input operation.
   */
  private handlePtyKey(client: ClientState, message: WSMessage): void {
    if (!this.onPtyKey) {
      throw new Error("PTY key operation is not enabled");
    }

    const sessionId = readSessionId(message.sessionId);
    const key = readText(message.key, "key", 128);
    const requestId = readRequestId(message.requestId);
    this.telemetry.ptyKeyOps += 1;

    this.queueInput(client, "pty_key", sessionId, requestId, key);
  }

  /**
   * Handle chunked paste operation.
   *
   * Chunks are assembled server-side and dispatched atomically once all chunks
   * arrive in strict order, preventing partial writes on transport interruption.
   */
  private handlePtyPaste(client: ClientState, message: WSMessage): void {
    if (!this.enablePtyPaste) {
      throw new Error("PTY paste operation is disabled");
    }
    if (!this.onPtyInput) {
      throw new Error("PTY paste operation is not enabled");
    }

    this.purgeExpiredPasteAssemblies(client);

    const sessionId = readSessionId(message.sessionId);
    const chunkData = readText(message.data, "data");
    const chunkIndex = readInteger(message.chunkIndex, "chunkIndex", 0);
    const chunkCount = readChunkCount(message.chunkCount);
    const requestId = readRequestId(message.requestId);

    if (!requestId) {
      throw new Error("Invalid message: 'requestId' is required for pty_paste");
    }

    const chunkBytes = Buffer.byteLength(chunkData, "utf-8");
    if (chunkBytes > MAX_WS_MESSAGE_BYTES) {
      throw new Error("Invalid message: 'data' exceeds max chunk size");
    }

    this.telemetry.ptyPasteOps += 1;
    const now = Date.now();
    let assembly = client.pasteAssemblies.get(requestId);

    if (!assembly) {
      if (client.pasteAssemblies.size >= WS_MAX_ACTIVE_PASTE_ASSEMBLIES_PER_CLIENT) {
        throw new Error("Too many concurrent paste operations");
      }
      if (chunkIndex !== 0) {
        throw new Error("Invalid message: pty_paste chunk stream must start at index 0");
      }

      assembly = {
        sessionId,
        chunkCount,
        nextChunkIndex: 0,
        chunks: new Array(chunkCount),
        totalBytes: 0,
        startedAt: now,
      };
      client.pasteAssemblies.set(requestId, assembly);
    } else {
      if (assembly.sessionId !== sessionId) {
        client.pasteAssemblies.delete(requestId);
        throw new Error("Invalid message: pty_paste requestId/sessionId mismatch");
      }
      if (assembly.chunkCount !== chunkCount) {
        client.pasteAssemblies.delete(requestId);
        throw new Error("Invalid message: pty_paste chunkCount mismatch");
      }
      if (now - assembly.startedAt > WS_PTY_PASTE_ASSEMBLY_TTL_MS) {
        client.pasteAssemblies.delete(requestId);
        throw new Error("Invalid message: pty_paste assembly timed out");
      }
    }

    if (chunkIndex !== assembly.nextChunkIndex) {
      client.pasteAssemblies.delete(requestId);
      throw new Error("Invalid message: pty_paste chunks must arrive in order");
    }

    // Browser slices count UTF-16 units. A split surrogate pair costs six bytes
    // in separate chunks but only four after joining the complete paste.
    const previous = assembly.chunks[chunkIndex - 1];
    const splitPair =
      previous &&
      isSurrogatePair(previous.charCodeAt(previous.length - 1), chunkData.charCodeAt(0));
    assembly.chunks[chunkIndex] = chunkData;
    assembly.nextChunkIndex += 1;
    assembly.totalBytes += chunkBytes - (splitPair ? 2 : 0);

    if (assembly.totalBytes > WS_MAX_PTY_PASTE_BYTES) {
      client.pasteAssemblies.delete(requestId);
      throw new Error(`Invalid message: pty_paste exceeds ${WS_MAX_PTY_PASTE_BYTES} bytes`);
    }

    if (assembly.nextChunkIndex < assembly.chunkCount) {
      return;
    }

    const fullPaste = assembly.chunks.join("");
    client.pasteAssemblies.delete(requestId);

    this.queueInput(client, "pty_paste", sessionId, requestId, fullPaste);
  }

  private handleSubscribe(client: ClientState, topic: WSTopic, sinceSeq?: number): void {
    if (!client.subscriptions.has(topic) && client.subscriptions.size >= WS_MAX_SUBSCRIPTIONS) {
      throw new Error(`Too many subscriptions (max ${WS_MAX_SUBSCRIPTIONS})`);
    }

    client.subscriptions.add(topic);
    this.telemetry.subscribeOps += 1;

    if (!topic.endsWith(":pty")) return;
    if (sinceSeq !== undefined) {
      this.telemetry.replayRequests += 1;
      this.telemetry.replayFramesSent += this.replayPtySince(client, topic, sinceSeq);
    }
    // The replay can fail and remove the client. The terminal then has no reader to release.
    if (this.watchTerminal && this.clients.has(client.ws) && !client.watches.has(topic))
      client.watches.set(topic, this.watchTerminal(topicSession(topic)));
  }

  private handleUnsubscribe(client: ClientState, topic: WSTopic): void {
    client.subscriptions.delete(topic);
    client.ptyBaseSequences.delete(topic);
    client.watches.get(topic)?.();
    client.watches.delete(topic);
    this.telemetry.unsubscribeOps += 1;
  }

  /**
   * Sliding fixed-window quotas for inbound messages per client.
   */
  private consumeMessageQuota(client: ClientState, rateClass: InboundRateClass): boolean {
    const now = Date.now();
    if (now - client.rateWindowStartedAt >= WS_RATE_WINDOW_MS) {
      client.rateWindowStartedAt = now;
      client.messagesInWindow = emptyRateWindow();
    }

    client.messagesInWindow[rateClass] += 1;
    return client.messagesInWindow[rateClass] <= RATE_LIMITS[rateClass].max;
  }

  /**
   * Handle notification-domain events from event bus.
   */
  private handleNotificationEvent(type: NotificationsMessage["type"], event: unknown): void {
    if (this.isShutdown) {
      return;
    }

    const topic: NotificationsTopic = "notifications";
    const message: NotificationsMessage = {
      topic,
      type,
      data: isRecord(event) ? event : {},
    };

    this.broadcastToTopic(topic, message);
  }

  private broadcastPtyFrame(
    topic: SessionPtyTopic,
    fullFrame: PtyOutputMessage,
    patchFrame?: PtyPatchMessage
  ): void {
    let fullJson: string | undefined;
    let patchJson: string | undefined;

    for (const client of this.clients.values()) {
      if (!client.subscriptions.has(topic)) {
        continue;
      }
      if (client.ws.readyState !== 1) {
        continue;
      }

      // A newer live screen can replace the preceding queued screen. A patch
      // based on the skipped screen cannot, so always replace with a full frame.
      const replace = client.pendingOutbound.at(-1)?.liveTopic === topic;
      let payload: string;
      if (
        patchFrame &&
        client.supportsPtyPatch &&
        client.ptyBaseSequences.get(topic) === patchFrame.baseSeq &&
        !replace
      ) {
        patchJson ??= JSON.stringify(patchFrame);
        payload = patchJson;
        this.telemetry.ptyPatchFramesBroadcast += 1;
      } else {
        fullJson ??= JSON.stringify(fullFrame);
        payload = fullJson;
      }
      if (this.sendToClient(client, payload, topic) && client.supportsPtyPatch) {
        client.ptyBaseSequences.set(topic, fullFrame.seq);
      }
    }
  }

  /**
   * Broadcast message to all clients subscribed to a topic
   */
  private broadcastToTopic(topic: WSTopic, message: OutboundWSMessage): void {
    const messageStr = JSON.stringify(message);

    for (const client of this.clients.values()) {
      // Check if client is subscribed to this topic
      if (!client.subscriptions.has(topic)) {
        continue;
      }

      // Skip closed connections
      if (client.ws.readyState !== 1) {
        // Not OPEN
        continue;
      }

      this.sendToClient(client, messageStr);
    }
  }

  private queueInput(
    client: ClientState,
    op: InputOperation,
    sessionId: string,
    requestId: string | undefined,
    value: string
  ): void {
    const bytes = Buffer.byteLength(value) + sessionId.length + (requestId?.length ?? 0);
    if (
      client.pendingInputs.size >= WS_MAX_PENDING_INPUTS ||
      client.pendingInputBytes + bytes > WS_MAX_PENDING_INPUT_BYTES
    ) {
      this.telemetry.inputQueueOverflows += 1;
      this.removeClient(client.ws, "backpressure", 1013, "Input queue full");
      return;
    }

    const input = { client, op, sessionId, requestId, value, bytes };
    client.pendingInputs.add(input);
    client.pendingInputBytes += bytes;
    if (
      !client.inputPauseTimer &&
      (client.pendingInputs.size >= WS_INPUT_PAUSE_COUNT ||
        client.pendingInputBytes >= WS_INPUT_PAUSE_BYTES)
    ) {
      client.ws.pause();
      this.telemetry.inputQueuePauses += 1;
      // Bun suspends its idle timeout while paused, even if the peer disappears.
      client.inputPauseTimer = setTimeout(() => {
        this.removeClient(client.ws, "backpressure", 1013, "Input stalled");
      }, WS_INPUT_PAUSE_TIMEOUT_MS);
    }

    const existing = this.inputsBySession.get(sessionId);
    if (existing) {
      existing.add(input);
      return;
    }
    const queue = new Set([input]);
    this.inputsBySession.set(sessionId, queue);
    void this.drainInputs(sessionId, queue);
  }

  private async drainInputs(sessionId: string, queue: Set<PendingInput>): Promise<void> {
    // Set iteration visits new arrivals in order and skips jobs removed on disconnect.
    for (const input of queue) {
      if (input.client.ws.readyState === 1) await this.dispatchInputOperation(input);
      queue.delete(input);
      this.releaseInput(input);
    }
    if (this.inputsBySession.get(sessionId) === queue) this.inputsBySession.delete(sessionId);
  }

  private releaseInput(input: PendingInput): void {
    const { client, bytes } = input;
    if (!client.pendingInputs.delete(input)) return;
    client.pendingInputBytes -= bytes;
    if (
      client.inputPauseTimer &&
      client.pendingInputs.size <= WS_INPUT_PAUSE_COUNT / 4 &&
      client.pendingInputBytes <= WS_INPUT_PAUSE_BYTES / 4
    ) {
      clearTimeout(client.inputPauseTimer);
      client.inputPauseTimer = undefined;
      if (client.ws.readyState === 1) client.ws.resume();
    }
  }

  private async dispatchInputOperation(input: PendingInput): Promise<void> {
    const { client, op, sessionId, requestId, value } = input;
    let reply: Record<string, unknown>;
    try {
      const dispatch = op === "pty_key" ? this.onPtyKey : this.onPtyInput;
      await dispatch?.(sessionId, value);
      if (!requestId) return;
      reply = { op: `${op}_ack`, sessionId, requestId };
    } catch (error) {
      this.telemetry.ptyInputDispatchErrors += 1;
      const blocked = error instanceof InputPolicyBlockedError ? error : undefined;
      const fallbackErrorMessage =
        op === "pty_key"
          ? "Failed to deliver PTY key input"
          : op === "pty_paste"
            ? "Failed to deliver PTY paste input"
            : "Failed to deliver PTY input";
      reply = {
        op: `${op}_error`,
        sessionId,
        requestId,
        error: blocked?.message ?? fallbackErrorMessage,
        ...(blocked && {
          code: blocked.code,
          status: blocked.status,
          policyAction: blocked.policyAction,
          provider: blocked.provider,
        }),
      };
    }

    if (!client.pendingInputs.has(input) || client.ws.readyState !== 1) return;
    this.sendToClient(client, JSON.stringify(reply));
  }

  private purgeExpiredPasteAssemblies(client: ClientState): void {
    const now = Date.now();
    for (const [requestId, assembly] of client.pasteAssemblies.entries()) {
      if (now - assembly.startedAt > WS_PTY_PASTE_ASSEMBLY_TTL_MS) {
        client.pasteAssemblies.delete(requestId);
      }
    }
  }

  /** Send the last screen if it is newer than the one the client already has. */
  private replayPtySince(client: ClientState, topic: WSTopic, sinceSeq: number): number {
    const frame = this.ptyLastFrameBySession.get(topicSession(topic));
    if (!frame || frame.seq <= sinceSeq) {
      this.telemetry.replayMisses += 1;
      return 0;
    }
    if (client.ws.readyState !== 1) return 0;
    if (!this.sendToClient(client, JSON.stringify(frame))) return 0;
    if (client.supportsPtyPatch) client.ptyBaseSequences.set(topic, frame.seq);
    return 1;
  }

  private createPtyPatch(
    frame: PtyOutputMessage,
    previous?: PtyOutputMessage
  ): PtyPatchMessage | undefined {
    if (!(this.enablePtyPatch && previous)) return undefined;

    const range = this.computePatch(previous.data, frame.data);
    if (!range) return undefined;

    const patch: PtyPatchMessage = {
      topic: frame.topic,
      type: "pty_patch",
      baseSeq: previous.seq,
      seq: frame.seq,
      ...range,
      ...(frame.cursor ? { cursor: frame.cursor } : {}),
    };

    // Only emit patch when it is actually smaller than full-frame payload.
    return JSON.stringify(patch).length < JSON.stringify(frame).length ? patch : undefined;
  }

  private computePatch(
    previous: string,
    current: string
  ): { start: number; deleteCount: number; data: string } | null {
    if (previous === current) {
      return null;
    }

    let start = 0;
    const minLength = Math.min(previous.length, current.length);
    while (start < minLength && previous.charCodeAt(start) === current.charCodeAt(start)) {
      start += 1;
    }

    // Many JSON decoders replace an isolated half of an emoji with U+FFFD.
    if (isSurrogatePair(current.charCodeAt(start - 1), current.charCodeAt(start))) start -= 1;
    let previousEnd = previous.length - 1;
    let currentEnd = current.length - 1;
    while (
      previousEnd >= start &&
      currentEnd >= start &&
      previous.charCodeAt(previousEnd) === current.charCodeAt(currentEnd)
    ) {
      previousEnd -= 1;
      currentEnd -= 1;
    }

    if (isSurrogatePair(current.charCodeAt(currentEnd), current.charCodeAt(currentEnd + 1))) {
      previousEnd += 1;
      currentEnd += 1;
    }

    return {
      start,
      deleteCount: Math.max(0, previousEnd - start + 1),
      data: current.slice(start, currentEnd + 1),
    };
  }

  /** Sends a message or queues it. Returns false after the client had to be removed. */
  private sendToClient(client: ClientState, message: string, liveTopic?: SessionPtyTopic): boolean {
    if (client.backpressureActive || client.pendingOutbound.length > 0) {
      return this.enqueuePendingOutbound(client, message, liveTopic);
    }
    return this.deliver(client, message);
  }

  private deliver(client: ClientState, payload: string): boolean {
    let status: number;
    try {
      status = client.ws.send(payload);
    } catch (error) {
      console.error(`Error sending to WebSocket:`, error);
      this.telemetry.sendErrors += 1;
      this.removeClient(client.ws, "send_error");
      return false;
    }

    if (status > 0) {
      client.consecutiveBackpressure = 0;
      this.telemetry.sendSuccess += 1;
      return true;
    }

    // 0 means dropped, -1 means backpressure.
    // Disconnect persistently slow or dropped clients to avoid unbounded pressure.
    if (status === -1) {
      this.telemetry.sendBackpressureSignals += 1;
      client.backpressureActive = true;
      client.consecutiveBackpressure += 1;
      if (client.consecutiveBackpressure < WS_MAX_CONSECUTIVE_BACKPRESSURE) {
        return true;
      }
      this.removeClient(client.ws, "backpressure", 1013, "Backpressure");
    } else {
      this.telemetry.sendDrops += 1;
      this.removeClient(client.ws, "drop", 1013, "Backpressure");
    }
    return false;
  }

  private flushPendingOutbound(client: ClientState): void {
    // Bun emitted "drain". If there is no queued payload, treat this as
    // full recovery and reset the backpressure streak.
    if (client.pendingOutbound.length === 0) {
      client.consecutiveBackpressure = 0;
    }
    client.backpressureActive = false;

    while (client.ws.readyState === 1) {
      const next = client.pendingOutbound.shift();
      if (!next) return;
      client.pendingOutboundBytes -= next.bytes;
      if (!this.deliver(client, next.payload) || client.backpressureActive) return;
      this.telemetry.sendQueueFlushes += 1;
    }
  }

  private enqueuePendingOutbound(
    client: ClientState,
    message: string,
    liveTopic?: SessionPtyTopic
  ): boolean {
    const bytes = Buffer.byteLength(message);
    const last = client.pendingOutbound.at(-1);
    const replace = liveTopic && last?.liveTopic === liveTopic;
    const nextMessageCount = client.pendingOutbound.length + (replace ? 0 : 1);
    const nextByteSize = client.pendingOutboundBytes + bytes - (replace ? last.bytes : 0);

    if (
      nextMessageCount > WS_MAX_PENDING_OUTBOUND_MESSAGES ||
      nextByteSize > WS_MAX_PENDING_OUTBOUND_BYTES
    ) {
      this.telemetry.sendQueueOverflows += 1;
      this.removeClient(client.ws, "backpressure", 1013, "Backpressure");
      return false;
    }

    if (replace) client.pendingOutbound.pop();
    client.pendingOutbound.push({ payload: message, bytes, liveTopic });
    client.pendingOutboundBytes = nextByteSize;
    this.telemetry.sendQueued += 1;
    return true;
  }

  private removeClient(
    ws: ServerWebSocket<unknown>,
    reason: DisconnectReason,
    closeCode?: number,
    closeReason?: string
  ): void {
    const client = this.clients.get(ws);
    if (!client) {
      return;
    }

    this.clients.delete(ws);
    for (const release of client.watches.values()) release();
    clearTimeout(client.inputPauseTimer);
    for (const input of client.pendingInputs) {
      this.inputsBySession.get(input.sessionId)?.delete(input);
    }
    client.pendingInputs.clear();
    client.pendingInputBytes = 0;
    client.pasteAssemblies.clear();
    client.pendingOutbound = [];
    client.pendingOutboundBytes = 0;
    this.telemetry.totalConnectionsDisconnected += 1;
    this.telemetry.disconnectReasons[reason] += 1;

    try {
      if (client.ws.readyState === 1) {
        // OPEN
        if (closeCode !== undefined || closeReason !== undefined) {
          client.ws.close(closeCode, closeReason);
        } else {
          client.ws.close();
        }
      }
    } catch {
      // best-effort close
    }
  }
}

function topicSession(topic: string): string {
  return topic.slice("session:".length, -":pty".length);
}

function isSurrogatePair(first: number, second: number): boolean {
  return first >= 0xd800 && first <= 0xdbff && second >= 0xdc00 && second <= 0xdfff;
}

interface EventBusSubscriber {
  on(event: string, handler: (event: unknown) => void): () => void;
}
