import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventBus } from "@codepiper/core";
import { MAX_SESSION_QUERY_LENGTH, MAX_SESSION_TAGS } from "@codepiper/core/src/sessionLibrary";
import { Database } from "../db/db";
import { SessionManager } from "../sessions/sessionManager";
import { createServer, type DaemonServer } from "./server";

describe("session library over the daemon socket", () => {
  let db: Database;
  let server: DaemonServer;
  let directory: string;
  let socket: string;

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "sl-"));
    socket = join(directory, "s");
    db = new Database();
    await db.init();
    const eventBus = new EventBus();
    const manager = new SessionManager(db, eventBus);
    db.createSession({
      id: "active",
      provider: "codex",
      cwd: "/projects/app",
      status: "STOPPED",
      metadata: { ui: { customName: "Old name" } },
    });
    db.createSession({
      id: "history",
      provider: "claude-code",
      cwd: "/work/Project A/release-100%_1",
      status: "CRASHED",
    });
    const live = {
      id: "active",
      provider: "codex",
      cwd: "/projects/app",
      status: "RUNNING" as const,
      metadata: { ui: { customName: "Alpha Build" } },
      createdAt: new Date(1),
      updatedAt: new Date(2),
    };
    spyOn(manager, "listSessions").mockReturnValue([live, { ...live, id: "transient" }]);
    server = await createServer(socket, manager, db, eventBus);
  });

  afterEach(async () => {
    await server?.stop();
    rmSync(directory, { recursive: true, force: true });
  });

  function put(id: string, body: unknown) {
    return fetch(`http://localhost/sessions/${id}/tags`, {
      method: "PUT",
      unix: socket,
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  }

  async function list(query = "") {
    const response = await fetch(`http://localhost/sessions${query}`, { unix: socket });
    expect(response.status).toBe(200);
    const result = (await response.json()) as {
      sessions: Array<{ id: string; status: string; tags: string[] }>;
    };
    return result.sessions;
  }

  test("preserves active-first ordering, de-duplicates persisted IDs and includes untagged rows", async () => {
    db.replaceSessionTags("active", ["Current"]);
    const sessions = await list();
    expect(sessions.map(({ id, status, tags }) => ({ id, status, tags }))).toEqual([
      { id: "active", status: "RUNNING", tags: ["current"] },
      { id: "transient", status: "RUNNING", tags: [] },
      { id: "history", status: "CRASHED", tags: [] },
    ]);
    expect(await list("?q=%20&tag=&status=&provider=")).toEqual(sessions);
  });

  test("replaces and clears active and historical tags, broadcasting only committed changes", async () => {
    const broadcast = spyOn(server.wsManager, "broadcastSessionChange");
    for (const id of ["active", "history"]) {
      const response = await put(id, { tags: [" Next  Week ", "next week", "R&D"] });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ tags: ["next week", "r&d"] });
      expect(broadcast).toHaveBeenCalledWith({
        type: "session_tags_updated",
        sessionId: id,
        tags: ["next week", "r&d"],
      });
    }
    expect(await list("?tag=R%26D")).toHaveLength(2);
    expect((await put("active", { tags: ["other"] })).status).toBe(200);
    expect((await list("?tag=next+week")).map((s) => s.id)).toEqual(["history"]);
    expect(await (await put("history", { tags: [] })).json()).toEqual({ tags: [] });
    expect(await list("?tag=R%26D")).toEqual([]);
    expect(broadcast).toHaveBeenCalledTimes(4);
    expect(db.getSession("active")?.metadata).toEqual({ ui: { customName: "Old name" } });
  });

  test("filters the full merged library by current name, ID, provider, directory, status and tags", async () => {
    db.replaceSessionTags("active", ["review"]);
    db.replaceSessionTags("history", ["preview", "last week"]);
    const ids = async (query: string) => (await list(`?${query}`)).map((s) => s.id);
    expect(await ids("q=old+name")).toEqual([]);
    expect(await ids("q=ALPHA+BUILD&status=running&tag=REVIEW&provider=codex")).toEqual(["active"]);
    expect(await ids("q=HISTor")).toEqual(["history"]);
    expect(await ids("q=Claude+Code")).toEqual(["history"]);
    expect(await ids("q=project+a%2Frelease-100%25_")).toEqual(["history"]);
    expect(await ids("q=review")).toEqual(["active", "history"]);
    expect(await ids("tag=review")).toEqual(["active"]);
    expect(await ids("tag=last+week&status=CRASHED")).toEqual(["history"]);
    expect(await ids("provider=codex&status=STOPPED")).toEqual([]);
    expect(await ids("q=absent")).toEqual([]);
  });

  test("rejects invalid edits and unknown sessions without writing or notifying", async () => {
    db.replaceSessionTags("history", ["keep"]);
    const broadcast = spyOn(server.wsManager, "broadcastSessionChange");
    for (const payload of [
      "{",
      null,
      {},
      { tags: null },
      { tags: "hello" },
      { tags: ["valid", 5] },
      { tags: [""] },
      { tags: ["one,two"] },
      { tags: ["new\nline"] },
      { tags: ["x".repeat(33)] },
      { tags: Array(MAX_SESSION_TAGS + 1).fill("duplicate") },
    ]) {
      const response = await put("history", payload);
      expect(response.status).toBe(400);
      expect(await response.json()).toHaveProperty("error");
    }
    expect((await put("missing", { tags: ["other"] })).status).toBe(404);
    expect((await put("missing", { tags: [] })).status).toBe(404);
    expect(broadcast).not.toHaveBeenCalled();
    expect(db.listSessionTags().get("history")).toEqual(["keep"]);
  });

  test("rejects ambiguous and oversized filters", async () => {
    for (const filter of [
      "tag=a&tag=b",
      "q=a&q=b",
      "tag=a%2Cb",
      `q=${"x".repeat(MAX_SESSION_QUERY_LENGTH + 1)}`,
      `q=${"+".repeat(MAX_SESSION_QUERY_LENGTH + 1)}`,
    ]) {
      const res = await fetch(`http://localhost/sessions?${filter}`, { unix: socket });
      expect(res.status).toBe(400);
      expect(await res.json()).toHaveProperty("error");
    }
  });
});
