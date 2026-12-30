import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventBus } from "@codepiper/core";
import { Database } from "../db/db";
import { SessionManager } from "../sessions/sessionManager";
import { createServer, type DaemonServer } from "./server";

describe("Policy Routes Integration", () => {
  let server: DaemonServer;
  let sessionManager: SessionManager;
  let tempDir: string;
  let socketPath: string;

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "codepiper-policy-"));
    socketPath = join(tempDir, "test.sock");

    const db = new Database(":memory:");
    await db.init();
    const eventBus = new EventBus();
    sessionManager = new SessionManager(db, eventBus);

    server = await createServer(socketPath, sessionManager, db, eventBus);
  });

  afterEach(async () => {
    // Stop all sessions before closing server/DB to avoid "closed database" errors
    await sessionManager?.stopAll();
    await server.stop();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("lists, creates, reads, updates and deletes a policy over the socket", async () => {
    const api = async (method: string, path: string, body?: object) => {
      const response = await fetch(`http://localhost${path}`, {
        unix: socketPath,
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    };

    const empty = await api("GET", "/policies");
    expect(empty.status).toBe(200);
    expect(empty.body.policies).toEqual([]);

    const created = await api("POST", "/policies", {
      id: "test-policy",
      name: "Test Policy",
      description: "Integration test policy",
      enabled: true,
      priority: 10,
      sessionId: null,
      rules: [{ id: "rule-1", action: "allow", tool: "Read", reason: "Safe operation" }],
    });
    expect(created.status).toBe(201);
    expect(created.body.policy.id).toBe("test-policy");
    expect(created.body.policy.name).toBe("Test Policy");

    const read = await api("GET", "/policies/test-policy");
    expect(read.status).toBe(200);
    expect(read.body.policy.id).toBe("test-policy");

    const change = { name: "Updated Name", priority: 50 };
    const updated = await api("PUT", "/policies/test-policy", change);
    expect(updated.status).toBe(200);
    expect(updated.body.policy.name).toBe("Updated Name");
    expect(updated.body.policy.priority).toBe(50);

    const deleted = await api("DELETE", "/policies/test-policy");
    expect(deleted.status).toBe(200);
    expect(deleted.body.success).toBe(true);
    expect((await api("GET", "/policies/test-policy")).status).toBe(404);
  });
});
