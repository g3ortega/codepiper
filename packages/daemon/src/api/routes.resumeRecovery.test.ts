import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { EventBus } from "@codepiper/core";
import { Database } from "../db/db";
import { PolicyEngine } from "../sessions/policyEngine";
import type { RouteContext } from "./routes";
import { handleCreateSession, handleRecoverSession, handleResumeSession } from "./routes";

const session = {
  id: "session-1",
  provider: "codex",
  cwd: process.cwd(),
  status: "RUNNING",
  createdAt: new Date(),
  updatedAt: new Date(),
};

const createRequest = (body: object) =>
  new Request("http://localhost/sessions", {
    method: "POST",
    body: JSON.stringify({ provider: "codex", cwd: process.cwd(), ...body }),
  });

describe("session create/resume/recover routes", () => {
  let db: Database;
  let ctx: RouteContext;

  beforeEach(async () => {
    db = new Database(":memory:");
    await db.init();
    ctx = {
      sessionManager: {
        createSession: mock(async () => ({ ...session, status: "STARTING" })),
        getSession: mock(() => undefined),
        adoptSession: mock(async () => session),
        resumeSession: mock(async () => session),
      } as any,
      db,
      eventBus: new EventBus(),
      policyEngine: new PolicyEngine({ defaultAction: "ask" }),
    };
  });

  afterEach(() => {
    db.close();
    mock.restore();
  });

  test("accepts providerResume payload on session create", async () => {
    const providerSessionId = "019c7285-ba64-7462-bbfc-4227f3e24e88";
    const providerResume = { providerSessionId: ` ${providerSessionId} `, mode: "resume" };
    const res = await handleCreateSession(createRequest({ providerResume }), ctx);
    expect(res.status).toBe(201);
    expect(ctx.sessionManager.createSession).toHaveBeenCalledTimes(1);
    expect(ctx.sessionManager.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "codex",
        providerResume: { providerSessionId, mode: "resume" },
      })
    );
  });

  test("invalid launch choices stop before any provider starts", async () => {
    for (const fields of [
      { model: 42 },
      { model: "--bad" },
      { model: null },
      { effort: [] },
      { effort: "bogus" },
      { model: "valid", args: ["-c", "model=other"] },
      { provider: "opencode", model: "example" },
    ])
      expect((await handleCreateSession(createRequest(fields), ctx)).status).toBe(400);
    expect(ctx.sessionManager.createSession).not.toHaveBeenCalled();
  });

  test("rejects unsupported OpenCode options before session creation", async () => {
    for (const options of [
      { dangerousMode: true },
      { args: ["--auto"] },
      { args: ["run", "test"] },
      { providerResume: { providerSessionId: "previous" } },
      { providerResume: { providerSessionId: "previous", mode: "fork" } },
    ]) {
      const response = await handleCreateSession(
        createRequest({ provider: "opencode", ...options }),
        ctx
      );
      expect(response.status).toBe(400);
      expect((await response.json()).error).toContain(Object.keys(options)[0]);
    }
    expect(ctx.sessionManager.createSession).not.toHaveBeenCalled();
  });

  test("rejects invalid providerResume.mode", async () => {
    const providerResume = { providerSessionId: "abc", mode: "invalid-mode" };
    const res = await handleCreateSession(createRequest({ providerResume }), ctx);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("providerResume.mode");
  });

  test("recover route uses adoptSession", async () => {
    const res = await handleRecoverSession(new Request("http://localhost"), ctx, "session-1");
    expect(res.status).toBe(200);
    expect(ctx.sessionManager.adoptSession).toHaveBeenCalledWith("session-1");
  });

  test("resume route uses resumeSession", async () => {
    const { resumeSession } = ctx.sessionManager;
    const resume = (body?: string) =>
      handleResumeSession(
        new Request("http://localhost", { method: "POST", body }),
        ctx,
        "session-1"
      );

    expect((await resume()).status).toBe(200);
    expect(resumeSession).toHaveBeenLastCalledWith("session-1", { restart: undefined });
    await resume(JSON.stringify({ model: "sonnet", restart: true }));
    expect(resumeSession).toHaveBeenLastCalledWith("session-1", { model: "sonnet", restart: true });
    for (const body of ["{", "[]", JSON.stringify({ restart: "yes" })])
      expect((await resume(body)).status).toBe(400);
    expect(resumeSession).toHaveBeenCalledTimes(2);
  });
});
