import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "../db/db";
import {
  handleAddPolicyToSet,
  handleApplyPolicySetToSession,
  handleCreatePolicySet,
  handleGetSessionPolicySets,
  handleListPolicyDecisions,
  handleRemovePolicyFromSet,
  handleRemovePolicySetFromSession,
} from "./policySetRoutes";
import type { RouteContext } from "./routes";

/** The handlers take the ids as arguments, so every request can use the same address. */
const request = (body?: object) =>
  new Request("http://localhost/", { method: "POST", body: JSON.stringify(body) });

describe("Policy Set API Routes", () => {
  let db: Database;
  let ctx: RouteContext;

  beforeEach(async () => {
    db = new Database(":memory:");
    await db.init();

    ctx = {
      db,
      sessionManager: {} as any,
      eventBus: {} as any,
      policyEngine: {} as any,
    };

    db.createPolicy({
      id: "policy-1",
      name: "Policy 1",
      enabled: true,
      priority: 10,
      sessionId: null,
      rules: [{ id: "rule-1", action: "allow", tool: "Read" }],
    });
    db.createPolicy({
      id: "policy-2",
      name: "Policy 2",
      enabled: true,
      priority: 5,
      sessionId: null,
      rules: [{ id: "rule-2", action: "deny", tool: "Write" }],
    });
    db.createSession({
      id: "session-1",
      provider: "claude-code",
      cwd: "/tmp",
      status: "RUNNING",
    });
  });

  afterEach(() => {
    db.close();
  });

  test("POST /policy-sets returns 409 for duplicate id", async () => {
    const first = await handleCreatePolicySet(request({ id: "set-1", name: "My Policy Set" }), ctx);
    expect(first.status).toBe(201);

    const res = await handleCreatePolicySet(request({ id: "set-1", name: "Another Name" }), ctx);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("already exists");
  });

  test("POST /policy-sets returns 422 for missing policy references", async () => {
    const res = await handleCreatePolicySet(
      request({
        id: "set-missing-policy",
        name: "Set with missing policy",
        policyIds: ["policy-1", "missing-policy"],
      }),
      ctx
    );
    expect(res.status).toBe(422);

    const body = await res.json();
    expect(body.error).toContain("referenced policies");
    expect(body.missingPolicyIds).toContain("missing-policy");
  });

  test("POST /policy-sets/:id/policies returns 409 when member already exists", async () => {
    db.createPolicySet({ id: "set-members", name: "Set Members", policyIds: ["policy-1"] });

    const res = await handleAddPolicyToSet(request({ policyId: "policy-1" }), ctx, "set-members");
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("already a member");
  });

  test("POST /sessions/:id/policy-sets returns 404 for missing session", async () => {
    db.createPolicySet({ id: "set-apply", name: "Apply Set", policyIds: ["policy-1"] });

    const req = request({ policySetId: "set-apply" });
    expect((await handleApplyPolicySetToSession(req, ctx, "missing-session")).status).toBe(404);
  });

  test("POST /sessions/:id/policy-sets returns 409 when policy set already applied", async () => {
    db.createPolicySet({ id: "set-applied", name: "Applied Set", policyIds: ["policy-1"] });
    const apply = () =>
      handleApplyPolicySetToSession(request({ policySetId: "set-applied" }), ctx, "session-1");

    expect((await apply()).status).toBe(200);
    const res = await apply();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("already applied");
  });

  test("DELETE /policy-sets/:id/policies/:policyId returns 404 when membership is missing", async () => {
    db.createPolicySet({ id: "set-remove", name: "Remove Set", policyIds: ["policy-1"] });

    const res = await handleRemovePolicyFromSet(request(), ctx, "set-remove", "policy-2");
    expect(res.status).toBe(404);
    expect((await res.json()).error).toContain("not a member");
  });

  test("DELETE /sessions/:id/policy-sets/:setId returns 404 when binding is missing", async () => {
    db.createPolicySet({ id: "set-not-bound", name: "Not Bound", policyIds: ["policy-1"] });

    const res = await handleRemovePolicySetFromSession(
      request(),
      ctx,
      "session-1",
      "set-not-bound"
    );
    expect(res.status).toBe(404);
    expect((await res.json()).error).toContain("not applied");
  });

  test("GET /sessions/:id/policy-sets returns 404 for missing session", async () => {
    const res = await handleGetSessionPolicySets(request(), ctx, "missing-session");
    expect(res.status).toBe(404);
  });

  test.each([
    ["decision", "maybe"],
    ["limit", "0"],
  ])("GET /policy-decisions returns 422 for invalid %s query", async (name, value) => {
    const req = new Request(`http://localhost/policy-decisions?${name}=${value}`);
    const res = await handleListPolicyDecisions(req, ctx);
    expect(res.status).toBe(422);
    expect((await res.json()).error).toContain(name);
  });
});
