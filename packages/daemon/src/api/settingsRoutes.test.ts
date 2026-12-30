import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { EventBus } from "@codepiper/core";
import { Database } from "../db/db";
import { SessionManager } from "../sessions/sessionManager";
import { createServer, type DaemonServer } from "./server";

describe("Settings Routes", () => {
  let server: DaemonServer;
  let socketPath: string;
  let tempDir: string;
  let db: Database;
  let eventBus: EventBus;
  let sessionManager: SessionManager;
  let restartCalls: number;

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "codepiper-settings-test-"));
    socketPath = path.join(tempDir, "test.sock");

    db = new Database(":memory:");
    await db.init();
    eventBus = new EventBus();
    sessionManager = new SessionManager(db, eventBus);
    restartCalls = 0;

    server = await createServer(socketPath, sessionManager, db, eventBus, {
      onRestartRequested: () => {
        restartCalls += 1;
      },
    });
  });

  afterEach(async () => {
    if (sessionManager) await sessionManager.stopAll();
    if (server) await server.stop();
    try {
      if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  });

  function fetchSocket(urlPath: string, init?: RequestInit) {
    return fetch(`http://localhost${urlPath}`, {
      ...init,
      unix: socketPath,
    } as any);
  }

  const put = (body: object) =>
    fetchSocket("/settings/daemon", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  /** A value for `notificationSoundMap` with this many characters after its prefix. */
  const sound = (length: number) => `data:audio/wav;base64,${"A".repeat(length)}`;

  describe("GET /settings/daemon", () => {
    test("returns default settings", async () => {
      const res = await fetchSocket("/settings/daemon");
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.settings.preserveSessions).toBe(false);
      expect(data.settings.defaultPolicyAction).toBe("ask");
      expect(data.settings.forwardSshAuthSock).toBe(true);
      expect(data.settings.codexHostAccessProfileEnabled).toBe(false);
      expect(data.settings.terminalFeatures.wsPtyPasteEnabled).toBe(true);
      expect(data.settings.terminalFeatures.latencyProbesEnabled).toBe(true);
      expect(data.settings.terminalFeatures.diagnosticsPanelEnabled).toBe(false);
      expect(data.settings.terminalFeatures.wsPtyPasteCanaryPercent).toBe(100);
      expect(data.settings.terminalFeatures.latencyProbesCanaryPercent).toBe(100);
      expect(data.settings.terminalFeatures.diagnosticsPanelCanaryPercent).toBe(0);
      expect(data.settings.notificationsEnabled).toBe(false);
      expect(data.settings.systemNotificationsEnabled).toBe(false);
      expect(data.settings.notificationSoundsEnabled).toBe(true);
      expect(data.settings.notificationEventDefaults).toEqual({});
      expect(data.settings.notificationSoundMap).toEqual({});
    });
  });

  describe("PUT /settings/daemon", () => {
    test("updates preserveSessions", async () => {
      const res = await put({ preserveSessions: true });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.settings.preserveSessions).toBe(true);
      expect(data.settings.defaultPolicyAction).toBe("ask");
    });

    test.each([
      ["defaultPolicyAction", "deny"],
      ["forwardSshAuthSock", false],
      ["codexHostAccessProfileEnabled", true],
    ])("updates %s to %s", async (key, value) => {
      const res = await put({ [key]: value });
      expect(res.status).toBe(200);
      expect((await res.json()).settings[key]).toBe(value);
    });

    test("updates defaultPolicyAction back to ask", async () => {
      await put({ defaultPolicyAction: "deny" });

      const res = await put({ defaultPolicyAction: "ask" });
      expect(res.status).toBe(200);
      expect((await res.json()).settings.defaultPolicyAction).toBe("ask");
    });

    test.each([
      ['defaultPolicyAction must be "ask" or "deny"', { defaultPolicyAction: "allow" }],
      ["preserveSessions must be a boolean", { preserveSessions: "yes" }],
      ["forwardSshAuthSock must be a boolean", { forwardSshAuthSock: "yes" }],
      ["codexHostAccessProfileEnabled must be a boolean", { codexHostAccessProfileEnabled: "yes" }],
      ["notificationsEnabled must be a boolean", { notificationsEnabled: "yes" }],
      ["systemNotificationsEnabled must be a boolean", { systemNotificationsEnabled: "yes" }],
      ["notificationSoundsEnabled must be a boolean", { notificationSoundsEnabled: "yes" }],
      [
        "notificationEventDefaults must be an object with boolean values",
        { notificationEventDefaults: { "session.turn_completed": "yes" } },
      ],
      [
        "notificationSoundMap must be an object with string values",
        { notificationSoundMap: { "session.turn_completed": true } },
      ],
      [
        "notificationEventDefaults must contain at most 128 entries",
        {
          notificationEventDefaults: Object.fromEntries(
            Array.from({ length: 129 }, (_value, index) => [`event.${index}`, index % 2 === 0])
          ),
        },
      ],
      ["notificationSoundMap values must not be empty", { notificationSoundMap: { default: "" } }],
      [
        "notificationSoundMap values must be at most 700000 bytes",
        { notificationSoundMap: { default: sound(700_001) } },
      ],
      [
        "notificationSoundMap total payload must be at most 900000 bytes",
        {
          notificationSoundMap: {
            default: sound(320_000),
            "session.turn_completed": sound(320_000),
            "session.permission_required": sound(320_000),
          },
        },
      ],
      [
        "wsPtyPasteCanaryPercent must be between 0 and 100",
        { terminalFeatures: { wsPtyPasteCanaryPercent: 101 } },
      ],
    ])("rejects a wrong value: %s", async (error, body) => {
      const res = await put(body);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe(error);
    });

    test("updates both settings at once", async () => {
      const res = await put({
        preserveSessions: true,
        defaultPolicyAction: "deny",
        forwardSshAuthSock: false,
        codexHostAccessProfileEnabled: true,
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.settings.preserveSessions).toBe(true);
      expect(data.settings.defaultPolicyAction).toBe("deny");
      expect(data.settings.forwardSshAuthSock).toBe(false);
      expect(data.settings.codexHostAccessProfileEnabled).toBe(true);
    });

    test("updates notification settings", async () => {
      const res = await put({
        notificationsEnabled: true,
        systemNotificationsEnabled: true,
        notificationSoundsEnabled: false,
        notificationEventDefaults: {
          "session.turn_completed": true,
          "session.permission_required": false,
        },
        notificationSoundMap: {
          "session.turn_completed": "chime",
        },
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.settings.notificationsEnabled).toBe(true);
      expect(data.settings.systemNotificationsEnabled).toBe(true);
      expect(data.settings.notificationSoundsEnabled).toBe(false);
      expect(data.settings.notificationEventDefaults).toEqual({
        "session.turn_completed": true,
        "session.permission_required": false,
      });
      expect(data.settings.notificationSoundMap).toEqual({
        "session.turn_completed": "chime",
      });
    });

    test("updates terminal feature flags and rollout percentages", async () => {
      const res = await put({
        terminalFeatures: {
          wsPtyPasteEnabled: false,
          latencyProbesEnabled: false,
          diagnosticsPanelEnabled: true,
          wsPtyPasteCanaryPercent: 45,
          latencyProbesCanaryPercent: 20,
          diagnosticsPanelCanaryPercent: 10,
        },
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.settings.terminalFeatures.wsPtyPasteEnabled).toBe(false);
      expect(data.settings.terminalFeatures.latencyProbesEnabled).toBe(false);
      expect(data.settings.terminalFeatures.diagnosticsPanelEnabled).toBe(true);
      expect(data.settings.terminalFeatures.wsPtyPasteCanaryPercent).toBe(45);
      expect(data.settings.terminalFeatures.latencyProbesCanaryPercent).toBe(20);
      expect(data.settings.terminalFeatures.diagnosticsPanelCanaryPercent).toBe(10);
    });

    test("rejects invalid JSON", async () => {
      const res = await fetchSocket("/settings/daemon", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: "not json",
      });
      expect(res.status).toBe(400);
    });
  });

  describe("POST /settings/daemon/restart", () => {
    test("schedules daemon restart", async () => {
      const res = await fetchSocket("/settings/daemon/restart", {
        method: "POST",
      });
      expect(res.status).toBe(202);
      const data = await res.json();
      expect(data.restarting).toBe(true);
      expect(typeof data.message).toBe("string");
      expect(restartCalls).toBe(1);
    });
  });
});
