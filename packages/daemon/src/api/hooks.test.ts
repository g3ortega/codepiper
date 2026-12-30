/**
 * Tests for hooks ingestion endpoint
 *
 * This endpoint receives hook events from `codepiper hook-forward` command
 * and processes them according to the event type.
 */

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { EventBus } from "@codepiper/core";
import type { Database } from "../db/db";
import { type HookContext, handleHookEvent } from "./hooks";

let mockDb: Database;
let mockEventBus: EventBus;
let ctx: HookContext;

const settings = {
  preserveSessions: false,
  defaultPolicyAction: "ask",
  forwardSshAuthSock: true,
  codexHostAccessProfileEnabled: false,
  terminalFeatures: {
    wsPtyPasteEnabled: true,
    latencyProbesEnabled: true,
    diagnosticsPanelEnabled: false,
    wsPtyPasteCanaryPercent: 100,
    latencyProbesCanaryPercent: 100,
    diagnosticsPanelCanaryPercent: 0,
  },
  notificationsEnabled: false,
  systemNotificationsEnabled: false,
  notificationSoundsEnabled: true,
  notificationEventDefaults: {},
  notificationSoundMap: {},
  updatedAt: new Date(),
};
const notifying = { ...settings, notificationsEnabled: true };

function post(body: string, headers = {}) {
  const request = new Request("http://localhost/hooks/claude", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body,
  });
  return handleHookEvent(request, ctx);
}

/** Posts one event of the test session. */
function hook(event: string, data: object, headers = {}) {
  return post(JSON.stringify({ sessionId: "test-session-123", event, data }), headers);
}

describe("Hooks Ingestion", () => {
  beforeEach(() => {
    mockDb = {
      getSession: mock(() => ({
        id: "test-session-123",
        provider: "claude-code" as const,
        cwd: "/test/cwd",
        status: "STARTING" as const,
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
      updateSession: mock(() => {}),
      insertEvent: mock(() => 1),
      getEventsBySessionId: mock(() => []),
      getDaemonSettings: mock(() => settings),
      getSessionNotificationPrefs: mock((sessionId: string) => ({
        sessionId,
        enabled: null,
        updatedAt: new Date(),
      })),
      insertSessionNotificationWithStatus: mock(() => ({ id: 1, inserted: true })),
      getSessionNotificationCounts: mock(() => ({
        totalUnread: 1,
        bySession: { "test-session-123": 1 },
      })),
    } as any;

    mockEventBus = {
      emit: mock(() => {}),
    } as any;

    ctx = { db: mockDb, eventBus: mockEventBus };
  });

  afterEach(() => {
    mock.restore();
  });

  describe("POST /hooks/claude", () => {
    test("should reject request without session ID", async () => {
      const response = await post(JSON.stringify({ event: "SessionStart", data: {} }));
      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body.error).toContain("sessionId");
    });

    test("should reject request without event type", async () => {
      const response = await post(JSON.stringify({ sessionId: "test-session-123" }));
      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body.error).toContain("event");
    });

    test("should reject invalid JSON", async () => {
      const response = await post("invalid json {");
      expect(response.status).toBe(400);
    });
  });

  describe("SessionStart event", () => {
    test("should process SessionStart event and update transcript path", async () => {
      const response = await hook("SessionStart", {
        session_id: "test-session-123",
        transcript_path: "/tmp/transcripts/test-session-123.jsonl",
        cwd: "/test/cwd",
        model: "claude-sonnet-4-5",
      });
      expect(response.status).toBe(200);

      expect(mockDb.updateSession).toHaveBeenCalledWith("test-session-123", {
        transcriptPath: "/tmp/transcripts/test-session-123.jsonl",
      });
      expect(mockDb.updateSession).toHaveBeenCalledWith("test-session-123", { status: "RUNNING" });

      expect(mockDb.insertEvent).toHaveBeenCalledWith({
        sessionId: "test-session-123",
        timestamp: expect.any(Date),
        source: "hook",
        type: "SessionStart",
        payload: expect.any(Object),
      });

      expect(mockEventBus.emit).toHaveBeenCalledWith("session:event", expect.any(Object));
    });

    test("should handle SessionStart without transcript path", async () => {
      const response = await hook("SessionStart", {
        session_id: "test-session-123",
        cwd: "/test/cwd",
        model: "claude-sonnet-4-5",
      });
      expect(response.status).toBe(200);

      expect(mockDb.updateSession).toHaveBeenCalledWith("test-session-123", { status: "RUNNING" });
    });

    test("should skip transcript tailer start when session is not actively managed", async () => {
      const setTranscriptPathMock = mock(async () => {});

      ctx.sessionManager = {
        getSession: mock(() => undefined),
        launched: mock(async () => {}),
        captureClaudeConversation: mock(() => {}),
        followClaude: mock(() => {}),
        setTranscriptPath: setTranscriptPathMock,
      } as any;

      const response = await hook("SessionStart", {
        transcript_path: "/tmp/transcripts/test-session-123.jsonl",
      });
      expect(response.status).toBe(200);
      expect(setTranscriptPathMock).not.toHaveBeenCalled();
    });
  });

  describe("Notification event", () => {
    test("should create session notification for permission_prompt when notifications are enabled", async () => {
      mockDb.insertEvent = mock(() => 42);
      mockDb.getDaemonSettings = mock(() => notifying);

      const response = await hook("Notification", {
        notification_type: "permission_prompt",
        message: "Waiting for permission decision",
      });
      expect(response.status).toBe(200);

      expect(mockDb.insertSessionNotificationWithStatus).toHaveBeenCalledWith({
        sessionId: "test-session-123",
        provider: "claude-code",
        eventType: "session.permission_required",
        sourceEventId: 42,
        title: "Permission required",
        body: "cwd is waiting for permission approval in Claude Code.",
        payload: {
          sessionId: "test-session-123",
          sessionLabel: "cwd",
          provider: "claude-code",
          hookEvent: "Notification",
          notificationType: "permission_prompt",
          message: "Waiting for permission decision",
        },
      });

      expect(mockEventBus.emit).toHaveBeenCalledWith(
        "session:event",
        expect.objectContaining({ sessionId: "test-session-123", type: "Notification" })
      );
      expect(mockEventBus.emit).toHaveBeenCalledWith(
        "notification:created",
        expect.objectContaining({
          sessionId: "test-session-123",
          eventType: "session.permission_required",
          sourceEventId: 42,
        })
      );
      expect(mockEventBus.emit).toHaveBeenCalledWith("notification:counts_updated", {
        totalUnread: 1,
        bySession: { "test-session-123": 1 },
      });
    });

    test("should process auth_success notification without status change", async () => {
      const response = await hook("Notification", {
        notification_type: "auth_success",
        message: "Authentication successful",
      });
      expect(response.status).toBe(200);

      expect(mockDb.updateSession).not.toHaveBeenCalled();

      expect(mockDb.insertEvent).toHaveBeenCalled();
      expect(mockEventBus.emit).toHaveBeenCalled();
    });
  });

  describe("Stop event", () => {
    test("should process Stop event and mark turn completed", async () => {
      const response = await hook("Stop", { reason: "turn_complete" });
      expect(response.status).toBe(200);

      expect(mockDb.insertEvent).toHaveBeenCalledWith({
        sessionId: "test-session-123",
        timestamp: expect.any(Date),
        source: "hook",
        type: "Stop",
        payload: expect.any(Object),
      });

      // Notifications are disabled by default.
      expect(mockDb.insertSessionNotificationWithStatus).not.toHaveBeenCalled();

      expect(mockEventBus.emit).toHaveBeenCalled();
    });

    test("should create session notification for Stop when notifications are enabled", async () => {
      mockDb.insertEvent = mock(() => 42);
      mockDb.getDaemonSettings = mock(() => notifying);

      const response = await hook("Stop", { reason: "turn_complete" });
      expect(response.status).toBe(200);

      expect(mockDb.insertSessionNotificationWithStatus).toHaveBeenCalledWith({
        sessionId: "test-session-123",
        provider: "claude-code",
        eventType: "session.turn_completed",
        sourceEventId: 42,
        title: "Turn completed",
        body: "cwd is ready for your next prompt.",
        payload: {
          sessionId: "test-session-123",
          sessionLabel: "cwd",
          provider: "claude-code",
          hookEvent: "Stop",
          reason: "turn_complete",
        },
      });

      expect(mockEventBus.emit).toHaveBeenCalledWith(
        "notification:created",
        expect.objectContaining({
          sessionId: "test-session-123",
          eventType: "session.turn_completed",
          sourceEventId: 42,
        })
      );
      expect(mockEventBus.emit).toHaveBeenCalledWith("notification:counts_updated", {
        totalUnread: 1,
        bySession: { "test-session-123": 1 },
      });
    });

    test.each([
      ["Operator Alpha", { ui: { customName: "Operator Alpha" } }],
      ["shop · rounding", { worktree: { repoRoot: "/code/shop", branch: "rounding" } }],
    ])("should name the session %s in Stop notification copy", async (sessionLabel, metadata) => {
      mockDb.insertEvent = mock(() => 42);
      mockDb.getSession = mock(() => ({
        id: "test-session-123",
        provider: "claude-code",
        cwd: "/test/cwd",
        status: "RUNNING",
        createdAt: new Date(),
        updatedAt: new Date(),
        metadata,
      }));
      mockDb.getDaemonSettings = mock(() => notifying);

      const response = await hook("Stop", { reason: "turn_complete" });
      expect(response.status).toBe(200);

      expect(mockDb.insertSessionNotificationWithStatus).toHaveBeenCalledWith(
        expect.objectContaining({
          body: `${sessionLabel} is ready for your next prompt.`,
          payload: expect.objectContaining({ sessionLabel }),
        })
      );
    });

    test("should skip notification fanout when Stop notification is deduplicated", async () => {
      mockDb.insertEvent = mock(() => 42);
      mockDb.getDaemonSettings = mock(() => notifying);
      mockDb.insertSessionNotificationWithStatus = mock(() => ({ id: 7, inserted: false }));

      const response = await hook("Stop", { reason: "turn_complete" });
      expect(response.status).toBe(200);
      expect(mockDb.insertSessionNotificationWithStatus).toHaveBeenCalled();
      expect(mockEventBus.emit).not.toHaveBeenCalledWith("notification:created", expect.anything());
      expect(mockEventBus.emit).not.toHaveBeenCalledWith(
        "notification:counts_updated",
        expect.anything()
      );
    });
  });

  describe("Event storage", () => {
    test("should preserve full event payload in database", async () => {
      const payload = {
        session_id: "test-session-123",
        transcript_path: "/tmp/test.jsonl",
        cwd: "/test/cwd",
        model: "claude-sonnet-4-5",
        extraField: "should be preserved",
      };

      await hook("SessionStart", payload);

      expect(mockDb.insertEvent).toHaveBeenCalledWith(expect.objectContaining({ payload }));
    });
  });

  describe("Event bus emission", () => {
    test("should include event ID in emitted event", async () => {
      mockDb.insertEvent = mock(() => 42); // Return event ID

      await hook("SessionStart", {});

      expect(mockEventBus.emit).toHaveBeenCalledWith(
        "session:event",
        expect.objectContaining({ id: 42 })
      );
    });
  });

  describe("Authentication", () => {
    test("should reject request without CODEPIPER_SECRET header", async () => {
      ctx.hookSecret = "test-hook-secret";

      const response = await hook("SessionStart", {});
      expect(response.status).toBe(403);
      const body = await response.json();
      expect(body.error).toContain("hook secret");
    });

    test("should reject request with invalid CODEPIPER_SECRET", async () => {
      ctx.hookSecret = "test-hook-secret";

      const response = await hook("SessionStart", {}, { "X-CodePiper-Secret": "wrong-secret" });
      expect(response.status).toBe(403);
      const body = await response.json();
      expect(body.error).toContain("hook secret");
    });

    test("should accept request with valid CODEPIPER_SECRET", async () => {
      ctx.hookSecret = "test-hook-secret";

      const response = await hook("SessionStart", {}, { "X-CodePiper-Secret": "test-hook-secret" });
      expect(response.status).toBe(200);

      const body = await response.json();
      expect(body.success).toBe(true);
      expect(mockDb.insertEvent).toHaveBeenCalled();
    });
  });
});
