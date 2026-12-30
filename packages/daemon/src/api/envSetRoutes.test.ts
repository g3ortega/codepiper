import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "../db/db";
import { handleCreateEnvSet, handleUpdateEnvSet } from "./envSetRoutes";
import type { RouteContext } from "./routes";

const request = (method: string, body: object) =>
  new Request("http://localhost/env-sets", { method, body: JSON.stringify(body) });

describe("Env Set API Routes", () => {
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
  });

  afterEach(() => {
    db.close();
  });

  test("POST /env-sets returns 409 for duplicate env set name", async () => {
    const create = (vars: object) =>
      handleCreateEnvSet(request("POST", { name: "shared-env-set", vars }), ctx);
    expect((await create({ API_KEY: "abc123" })).status).toBe(201);

    const res = await create({ TOKEN: "def456" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("already exists");
  });

  test("PUT /env-sets/:id returns 422 when no updatable fields are provided", async () => {
    const body = { name: "update-target", vars: { API_KEY: "abc123" } };
    const created = await handleCreateEnvSet(request("POST", body), ctx);
    expect(created.status).toBe(201);

    const { envSet } = await created.json();
    expect((await handleUpdateEnvSet(request("PUT", {}), ctx, envSet.id)).status).toBe(422);
  });

  test("changes some variables and keeps the others", async () => {
    db.createEnvSet({ id: "api", name: "api", vars: { KEEP: "1", CHANGE: "2", DROP: "3" } });
    const update = (body: object) => handleUpdateEnvSet(request("PUT", body), ctx, "api");
    expect((await update({ name: "renamed" })).status).toBe(200);
    expect((await update({ set: { CHANGE: "4", ADD: "5" }, unset: ["DROP"] })).status).toBe(200);
    expect(db.decryptEnvSetVars("api")).toEqual({ KEEP: "1", CHANGE: "4", ADD: "5" });

    for (const body of [{ set: { A: 1 } }, { unset: "KEEP" }, { set: { A: "1" }, vars: {} }])
      expect((await update(body)).status).toBe(400);
    expect((await update({ vars: { ONLY: "6" } })).status).toBe(200);
    expect(db.decryptEnvSetVars("api")).toEqual({ ONLY: "6" });
  });
});
