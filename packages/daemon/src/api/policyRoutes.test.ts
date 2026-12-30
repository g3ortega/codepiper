import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { EventBus } from "@codepiper/core";
import { Database } from "../db/db";
import { SessionManager } from "../sessions/sessionManager";
import {
  handleCreatePolicy,
  handleDeletePolicy,
  handleGetPolicy,
  handleListPolicies,
  handleUpdatePolicy,
} from "./policyRoutes";
import type { RouteContext } from "./routes";

const request = (method: string, body?: unknown) =>
  new Request("http://localhost/policies", { method, body: JSON.stringify(body) });

describe("Policy API Routes", () => {
  let db: Database;
  let ctx: RouteContext;

  beforeEach(async () => {
    db = new Database(":memory:");
    await db.init();

    const eventBus = new EventBus();
    const sessionManager = new SessionManager(db, eventBus);

    ctx = {
      db,
      eventBus,
      sessionManager,
    };
  });

  afterEach(async () => {
    db.close();
  });

  const addPolicy = (id: string, change = {}) =>
    db.createPolicy({
      id,
      name: id,
      enabled: true,
      priority: 0,
      sessionId: null,
      rules: [{ id: "rule-1", action: "allow", tool: "*" }],
      ...change,
    });

  describe("GET /policies", () => {
    const list = (query = "") =>
      handleListPolicies(new Request(`http://localhost/policies${query}`), ctx);

    it("should list all policies", async () => {
      addPolicy("policy-1", { priority: 10 });
      addPolicy("policy-2", { priority: 20 });

      const res = await list();
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.policies).toHaveLength(2);
      expect(body.policies[0].id).toBe("policy-2"); // Higher priority first
      expect(body.policies[1].id).toBe("policy-1");
    });

    it("should filter policies by enabled status", async () => {
      addPolicy("enabled-policy");
      addPolicy("disabled-policy", { enabled: false });

      const res = await list("?enabled=true");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.policies).toHaveLength(1);
      expect(body.policies[0].id).toBe("enabled-policy");
    });

    it("should filter policies by session id", async () => {
      db.createSession({
        id: "test-session",
        provider: "claude-code",
        cwd: "/test",
        status: "RUNNING",
      });
      addPolicy("global-policy");
      addPolicy("session-policy", { priority: 50, sessionId: "test-session" });

      const res = await list("?sessionId=test-session");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.policies).toHaveLength(1);
      expect(body.policies[0].id).toBe("session-policy");
    });

    it("should handle global policies with sessionId=null", async () => {
      addPolicy("global-policy");

      const res = await list("?sessionId=null");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.policies).toHaveLength(1);
      expect(body.policies[0].id).toBe("global-policy");
    });

    it("replies null as the session of a global policy and lists the older of two equal priorities first", async () => {
      const old = { id: "old", name: "Old", rules: [] };
      db.createPolicy(old);
      await Bun.sleep(2);
      db.createPolicy({ ...old, id: "new" });
      await Bun.sleep(2);
      db.createPolicy({ ...old, id: "first", priority: 1 });

      const { policies } = await (await list()).json();
      expect(policies.map((policy: { id: string }) => policy.id)).toEqual(["first", "old", "new"]);
      expect(policies[0].sessionId).toBeNull();

      const one = await handleGetPolicy(request("GET"), ctx, "old");
      expect((await one.json()).policy.sessionId).toBeNull();
    });
  });

  describe("POST /policies", () => {
    it("should create a new policy", async () => {
      const policyData = {
        id: "new-policy",
        name: "New Policy",
        description: "A test policy",
        enabled: true,
        priority: 50,
        sessionId: null,
        rules: [
          { id: "rule-1", action: "allow", tool: ["Read", "Glob"], reason: "Safe operations" },
        ],
      };
      const res = await handleCreatePolicy(request("POST", policyData), ctx);
      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.policy.id).toBe("new-policy");
      expect(body.policy.name).toBe("New Policy");
      expect(body.policy.rules).toEqual(policyData.rules);
      expect(db.getPolicy("new-policy")).toBeDefined();
    });

    it("should validate required fields", async () => {
      const res = await handleCreatePolicy(request("POST", { name: "Missing Fields" }), ctx);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain("Missing required field");
    });

    it("saves a global policy from only a name and rules", async () => {
      const rules = [{ id: "r", action: "allow", tool: "Read" }];
      const res = await handleCreatePolicy(request("POST", { name: "Reads", rules }), ctx);
      expect(res.status).toBe(201);
      const { policy } = await res.json();
      expect(policy).toMatchObject({ name: "Reads", enabled: true, priority: 0, rules });
      expect(policy.sessionId ?? null).toBeNull();
      expect(policy.id).toBeString();
    });

    it("refuses rules the engine would misread, on create and on update", async () => {
      const send = (rules: unknown) =>
        handleCreatePolicy(request("POST", { name: "x", rules }), ctx);
      for (const [rule, message] of [
        [{ pattern: "Read", action: "allow" }, "unknown fields: pattern"],
        [{ tool: "Read", action: "approve" }, "action must be"],
        [{ action: "allow" }, "would allow every tool"],
        [{ action: "allow", args: {} }, "would allow every tool"],
        [{ action: "deny", tool: 3 }, "tool must be a pattern"],
        [{ action: "deny", args: { command: null } }, "args must map"],
        [null, "must be an object"],
      ] as const) {
        const res = await send([rule]);
        expect(res.status).toBe(400);
        expect((await res.json()).error).toContain(message);
      }
      expect((await send([{ action: "deny" }])).status).toBe(201);

      const [saved] = db.listPolicies();
      const update = await handleUpdatePolicy(
        request("PUT", { rules: [{ action: "allow" }] }),
        ctx,
        saved?.id ?? ""
      );
      expect(update.status).toBe(400);
    });

    it("should validate rules is an array", async () => {
      const res = await handleCreatePolicy(
        request("POST", {
          id: "bad-policy",
          name: "Bad Policy",
          enabled: true,
          priority: 0,
          sessionId: null,
          rules: "not-an-array",
        }),
        ctx
      );
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain("Field 'rules' must be an array");
    });

    it("should handle invalid JSON", async () => {
      const req = new Request("http://localhost/policies", {
        method: "POST",
        body: "invalid-json",
      });
      const res = await handleCreatePolicy(req, ctx);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain("Invalid JSON");
    });

    it("should reject duplicate policy id", async () => {
      addPolicy("duplicate-id");

      const res = await handleCreatePolicy(
        request("POST", {
          id: "duplicate-id",
          name: "Second",
          enabled: true,
          priority: 0,
          sessionId: null,
          rules: [{ id: "rule-1", action: "deny" }],
        }),
        ctx
      );
      expect(res.status).toBe(409);
      expect((await res.json()).error).toContain("already exists");
    });
  });

  describe("GET /policies/:id", () => {
    it("should get policy by id", async () => {
      addPolicy("get-policy", {
        name: "Get Policy",
        description: "Test description",
        priority: 25,
      });

      const res = await handleGetPolicy(request("GET"), ctx, "get-policy");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.policy.id).toBe("get-policy");
      expect(body.policy.name).toBe("Get Policy");
      expect(body.policy.description).toBe("Test description");
      expect(body.policy.priority).toBe(25);
    });

    it("should return 404 for non-existent policy", async () => {
      const res = await handleGetPolicy(request("GET"), ctx, "non-existent");
      expect(res.status).toBe(404);
      expect((await res.json()).error).toContain("not found");
    });
  });

  describe("PUT /policies/:id", () => {
    it("should update policy fields", async () => {
      addPolicy("update-policy", {
        name: "Original Name",
        description: "Original Description",
        priority: 10,
      });

      const updates = {
        name: "Updated Name",
        description: "Updated Description",
        enabled: false,
        priority: 50,
      };
      const res = await handleUpdatePolicy(request("PUT", updates), ctx, "update-policy");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.policy.name).toBe("Updated Name");
      expect(body.policy.description).toBe("Updated Description");
      expect(body.policy.enabled).toBe(false);
      expect(body.policy.priority).toBe(50);
    });

    it("should update policy rules", async () => {
      addPolicy("update-rules");

      const rules = [
        { id: "rule-1", action: "deny", tool: "Write" },
        { id: "rule-2", action: "allow", tool: "Read" },
      ];
      const res = await handleUpdatePolicy(request("PUT", { rules }), ctx, "update-rules");
      expect(res.status).toBe(200);
      expect((await res.json()).policy.rules).toEqual(rules);
    });

    it("should return 404 for non-existent policy", async () => {
      const res = await handleUpdatePolicy(
        request("PUT", { name: "Updated" }),
        ctx,
        "non-existent"
      );
      expect(res.status).toBe(404);
      expect((await res.json()).error).toContain("not found");
    });

    it("should handle invalid JSON", async () => {
      addPolicy("test-policy");

      const req = new Request("http://localhost/policies/test-policy", {
        method: "PUT",
        body: "invalid-json",
      });
      const res = await handleUpdatePolicy(req, ctx, "test-policy");
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain("Invalid JSON");
    });

    it("should validate rules array when updating", async () => {
      addPolicy("test-policy");

      const res = await handleUpdatePolicy(
        request("PUT", { rules: "not-an-array" }),
        ctx,
        "test-policy"
      );
      expect(res.status).toBe(400);
      expect((await res.json()).error).toContain("Field 'rules' must be an array");
    });
  });

  describe("DELETE /policies/:id", () => {
    it("should delete policy", async () => {
      addPolicy("delete-policy");
      expect(db.getPolicy("delete-policy")).toBeDefined();

      const res = await handleDeletePolicy(request("DELETE"), ctx, "delete-policy");
      expect(res.status).toBe(200);
      expect((await res.json()).success).toBe(true);
      expect(db.getPolicy("delete-policy")).toBeUndefined();
    });

    it("should return 404 for non-existent policy", async () => {
      const res = await handleDeletePolicy(request("DELETE"), ctx, "non-existent");
      expect(res.status).toBe(404);
      expect((await res.json()).error).toContain("not found");
    });
  });
});
