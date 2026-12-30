/**
 * SessionManager WebSocket Integration Tests
 *
 * Tests PTY output broadcasting to WebSocket clients
 */

import { beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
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
    } as unknown as WebSocketManager;
    sessionManager.setWebSocketManager(mockWsManager);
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
      readPaneState: async () => "input",
    } as unknown as TmuxSession);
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
    db.updateSession(id, { status: "STOPPED" });
    sessionManager.updateSessionStatus(id, "STOPPED");
    const broadcast = spyOn(mockWsManager, "broadcastSessionChange").mockClear();
    await event("Notification", "permission_prompt");
    await event("SessionStart");
    expect(db.getSession(id)?.status).toBe("STOPPED");
    expect(sessionManager.getSession(id)?.status).toBe("STOPPED");
    expect(broadcast).not.toHaveBeenCalled();
    db.close();
  });

  const id = "test-session";
  const registerStarting = (manager: SessionManager) => {
    const times = { createdAt: new Date(), updatedAt: new Date() };
    manager.registerSession(
      { id, provider: "claude-code", cwd: "/tmp", status: "STARTING", ...times },
      { closed: false } as TmuxSession
    );
  };

  it("sends every output of a terminal in order, and the first one means that it runs", () => {
    const outputs = ["Output 1\n", "Output 2\n", "Output 3\n"];
    registerStarting(sessionManager);
    for (const output of outputs) {
      (sessionManager as any).handlePtyData(id, output);
      expect(sessionManager.getSession(id)?.status).toBe("RUNNING");
    }

    expect(mockWsManager.broadcastPtyData).toHaveBeenCalledTimes(3);
    for (const [i, output] of outputs.entries())
      expect(mockWsManager.broadcastPtyData).toHaveBeenNthCalledWith(i + 1, id, output);
  });

  it("reads the output of a terminal also when no WebSocket manager is set", () => {
    const alone = new SessionManager(db, eventBus);
    registerStarting(alone);
    (alone as any).handlePtyData(id, "output");
    expect(alone.getSession(id)?.status).toBe("RUNNING");
  });
});
