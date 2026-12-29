/**
 * SessionManager WebSocket Integration Tests
 *
 * Tests PTY output broadcasting to WebSocket clients
 */

import { beforeEach, describe, expect, it, mock } from "bun:test";
import { EventBus } from "@codepiper/core";
import { handleHookEvent } from "../api/hooks";
import type { WebSocketManager } from "../api/ws";
import { Database } from "../db/db";
import { SessionManager } from "./sessionManager";
import type { TmuxSession } from "./tmuxSession";

describe("SessionManager WebSocket Integration", () => {
  let db: Database;
  let eventBus: EventBus;
  let sessionManager: SessionManager;
  let mockWsManager: WebSocketManager;

  beforeEach(async () => {
    db = new Database(":memory:");
    await db.init();
    eventBus = new EventBus();
    sessionManager = new SessionManager(db, eventBus);

    mockWsManager = {
      broadcastPtyData: mock(() => {}),
      broadcastSessionChange: mock(() => {}),
      getConnectionCount: mock(() => 0),
      handleConnect: mock(() => {}),
      handleDisconnect: mock(() => {}),
      handleMessage: mock(() => {}),
      handleProviderEvent: mock(() => {}),
      shutdown: mock(() => {}),
    } as unknown as WebSocketManager;
  });

  it("updates the waiting queue and SQLite together without reviving a stopped process", async () => {
    const id = "waiting-test";
    db.createSession({ id, provider: "claude-code", cwd: "/work", status: "RUNNING" });
    const session = db.getSession(id);
    if (!session) throw new Error("missing test session");
    sessionManager.registerSession(session, {
      pid: 2,
      closed: false,
      write: () => {},
    } as unknown as TmuxSession);
    sessionManager.setWebSocketManager(mockWsManager);
    async function event(event: string, type?: string) {
      const response = await handleHookEvent(
        new Request("http://localhost/hooks/claude", {
          method: "POST",
          body: JSON.stringify({ sessionId: id, event, data: { notification_type: type } }),
        }),
        { sessionManager, db, eventBus }
      );
      expect(response.status).toBe(200);
    }
    for (const [name, type, status] of [
      ["Notification", "permission_prompt", "NEEDS_PERMISSION"],
      ["Stop", undefined, "RUNNING"],
      ["Notification", "permission_prompt", "NEEDS_PERMISSION"],
      ["Notification", "idle_prompt", "NEEDS_INPUT"],
      ["Stop", undefined, "RUNNING"],
    ] as const) {
      await event(name, type);
      expect(db.getSession(id)?.status).toBe(status);
      expect(sessionManager.getSession(id)?.status).toBe(status);
      expect(mockWsManager.broadcastSessionChange).toHaveBeenLastCalledWith({
        type: "session_updated",
        session: expect.objectContaining({ id, status }),
      });
    }
    await event("SessionStart");
    expect(mockWsManager.broadcastSessionChange).toHaveBeenCalledTimes(5);
    db.updateSession(id, { status: "STOPPED" });
    sessionManager.updateSessionStatus(id, "STOPPED");
    await event("Notification", "permission_prompt");
    await event("SessionStart");
    expect(db.getSession(id)?.status).toBe("STOPPED");
    expect(sessionManager.getSession(id)?.status).toBe("STOPPED");
    expect(mockWsManager.broadcastSessionChange).toHaveBeenCalledTimes(6);
    db.close();
  });

  it("should broadcast PTY data when WebSocketManager is set", async () => {
    sessionManager.setWebSocketManager(mockWsManager);

    const sessionId = "test-session-123";
    const ptyOutput = "Hello from PTY\n";

    const mockPty = {
      pid: 12345,
      closed: false,
      write: mock(() => {}),
      resize: mock(() => {}),
      kill: mock(() => Promise.resolve()),
      waitExit: mock(() => Promise.resolve({ exitCode: 0, signal: null })),
    } as unknown as TmuxSession;

    const session = {
      id: sessionId,
      provider: "claude-code" as const,
      cwd: "/tmp",
      status: "STARTING" as const,
      createdAt: new Date(),
      updatedAt: new Date(),
      pid: 12345,
    };

    sessionManager.registerSession(session, mockPty);

    (sessionManager as any).handlePtyData(sessionId, ptyOutput);

    expect(mockWsManager.broadcastPtyData).toHaveBeenCalledTimes(1);
    expect(mockWsManager.broadcastPtyData).toHaveBeenCalledWith(sessionId, ptyOutput);
  });

  it("should not broadcast PTY data when WebSocketManager is not set", async () => {
    const sessionId = "test-session-456";
    const ptyOutput = "Output without WS\n";

    const mockPty = {
      pid: 12346,
      closed: false,
      write: mock(() => {}),
      resize: mock(() => {}),
      kill: mock(() => Promise.resolve()),
      waitExit: mock(() => Promise.resolve({ exitCode: 0, signal: null })),
    } as unknown as TmuxSession;

    const session = {
      id: sessionId,
      provider: "claude-code" as const,
      cwd: "/tmp",
      status: "STARTING" as const,
      createdAt: new Date(),
      updatedAt: new Date(),
      pid: 12346,
    };

    sessionManager.registerSession(session, mockPty);

    (sessionManager as any).handlePtyData(sessionId, ptyOutput);

    expect(mockWsManager.broadcastPtyData).not.toHaveBeenCalled();
  });

  it("should update session status to RUNNING on first PTY output", async () => {
    sessionManager.setWebSocketManager(mockWsManager);

    const sessionId = "test-session-789";
    const ptyOutput = "First output\n";

    const mockPty = {
      pid: 12347,
      closed: false,
      write: mock(() => {}),
      resize: mock(() => {}),
      kill: mock(() => Promise.resolve()),
      waitExit: mock(() => Promise.resolve({ exitCode: 0, signal: null })),
    } as unknown as TmuxSession;

    const session = {
      id: sessionId,
      provider: "claude-code" as const,
      cwd: "/tmp",
      status: "STARTING" as const,
      createdAt: new Date(),
      updatedAt: new Date(),
      pid: 12347,
    };

    sessionManager.registerSession(session, mockPty);

    (sessionManager as any).handlePtyData(sessionId, ptyOutput);

    const updatedSession = sessionManager.getSession(sessionId);
    expect(updatedSession?.status).toBe("RUNNING");

    expect(mockWsManager.broadcastPtyData).toHaveBeenCalledWith(sessionId, ptyOutput);
  });

  it("should broadcast multiple PTY outputs in sequence", async () => {
    sessionManager.setWebSocketManager(mockWsManager);

    const sessionId = "test-session-999";
    const outputs = ["Output 1\n", "Output 2\n", "Output 3\n"];

    const mockPty = {
      pid: 12348,
      closed: false,
      write: mock(() => {}),
      resize: mock(() => {}),
      kill: mock(() => Promise.resolve()),
      waitExit: mock(() => Promise.resolve({ exitCode: 0, signal: null })),
    } as unknown as TmuxSession;

    const session = {
      id: sessionId,
      provider: "claude-code" as const,
      cwd: "/tmp",
      status: "RUNNING" as const,
      createdAt: new Date(),
      updatedAt: new Date(),
      pid: 12348,
    };

    sessionManager.registerSession(session, mockPty);

    for (const output of outputs) {
      (sessionManager as any).handlePtyData(sessionId, output);
    }

    expect(mockWsManager.broadcastPtyData).toHaveBeenCalledTimes(outputs.length);

    for (let i = 0; i < outputs.length; i++) {
      expect(mockWsManager.broadcastPtyData).toHaveBeenNthCalledWith(i + 1, sessionId, outputs[i]);
    }
  });

  it("should allow setting WebSocketManager after SessionManager creation", () => {
    const newSessionManager = new SessionManager(db, eventBus);

    newSessionManager.setWebSocketManager(mockWsManager);

    const sessionId = "test-session-late";
    const ptyOutput = "Late WS setup\n";

    const mockPty = {
      pid: 12349,
      closed: false,
      write: mock(() => {}),
      resize: mock(() => {}),
      kill: mock(() => Promise.resolve()),
      waitExit: mock(() => Promise.resolve({ exitCode: 0, signal: null })),
    } as unknown as TmuxSession;

    const session = {
      id: sessionId,
      provider: "claude-code" as const,
      cwd: "/tmp",
      status: "STARTING" as const,
      createdAt: new Date(),
      updatedAt: new Date(),
      pid: 12349,
    };

    newSessionManager.registerSession(session, mockPty);

    (newSessionManager as any).handlePtyData(sessionId, ptyOutput);
    expect(mockWsManager.broadcastPtyData).toHaveBeenCalledWith(sessionId, ptyOutput);
  });
});
