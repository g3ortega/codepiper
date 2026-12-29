import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "../db/db";
import type { RouteContext } from "./routes";
import {
  handleBrowseFolders,
  handleCreateWorkspace,
  handleUpdateWorkspace,
} from "./workspaceRoutes";

describe("POST /workspaces/browse", () => {
  let path: string;
  beforeEach(() => {
    path = mkdtempSync(join(tmpdir(), "folder-list-"));
  });
  afterEach(() => rmSync(path, { recursive: true, force: true }));

  function browse(body: unknown) {
    return handleBrowseFolders(
      new Request("http://localhost/workspaces/browse", {
        method: "POST",
        body: JSON.stringify(body),
      })
    );
  }

  test("lists just the next level and keeps the path of a linked folder", async () => {
    mkdirSync(join(path, "Client 2", "draft"), { recursive: true });
    mkdirSync(join(path, "Client 10"));
    mkdirSync(join(path, ".hidden"));
    writeFileSync(join(path, "notes"), "local text");
    symlinkSync("Client 2", join(path, "Shortcut"));
    symlinkSync("notes", join(path, "Not a folder"));
    symlinkSync("gone", join(path, "Broken"));
    const response = await browse({ path });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      directory: path,
      folders: [
        { name: "Client 2", linked: false },
        { name: "Client 10", linked: false },
        { name: "Shortcut", linked: true },
      ],
      nextOffset: null,
    });
    const shortcut = join(path, "Shortcut");
    expect(await (await browse({ path: shortcut })).json()).toEqual({
      directory: shortcut,
      folders: [{ name: "draft", linked: false }],
      nextOffset: null,
    });
    expect((await (await browse({ path, hidden: true, query: "HIDDEN" })).json()).folders).toEqual([
      { name: ".hidden", linked: false },
    ]);
  });

  test("matches across pages, preserving accents, spaces and the original spelling", async () => {
    for (let n = 1; n <= 51; n++) mkdirSync(join(path, `project ${n}`));
    mkdirSync(join(path, "Zürich team"));
    const first = await (await browse({ path })).json();
    expect(first.folders).toHaveLength(50);
    expect(first.nextOffset).toBe(50);
    const last = await (await browse({ path, offset: first.nextOffset })).json();
    expect(last.folders[0].name).toBe("project 51");
    expect(last.nextOffset).toBeNull();
    const search = await (await browse({ path, query: "ZU\u0308rich" })).json();
    expect(search.folders).toEqual([last.folders[1]]);
    expect(search.folders[0].name.normalize()).toBe("Zürich team");
    expect((await (await browse({ path, query: "absent" })).json()).folders).toEqual([]);
  });

  test("matches a full name before prefixes and partial matches", async () => {
    for (const name of ["set 2", "set 2 draft", "new set 2"]) mkdirSync(join(path, name));
    const result = await (await browse({ path, query: "set 2" })).json();
    expect(result.folders).toEqual([
      { name: "set 2", linked: false },
      { name: "set 2 draft", linked: false },
      { name: "new set 2", linked: false },
    ]);
  });

  test("rejects unusable paths and never treats a file or missing folder as empty", async () => {
    for (const body of [
      null,
      [],
      { path: 2 },
      { path: "relative" },
      { path: "/a/../b" },
      { path: "~/../b" },
      { path: "/a\0b" },
      { path: "/a\nb" },
      { path: "/".repeat(4097) },
      { path, query: "ab/c" },
      { path, query: 1 },
      { path, query: "a".repeat(256) },
      { path, offset: -1 },
      { path, offset: 0.3 },
      { path, hidden: "true" },
    ]) {
      expect((await browse(body)).status).toBe(400);
    }
    writeFileSync(join(path, "notes"), "local text");
    for (const name of ["notes", "missing"]) {
      const reply = await browse({ path: join(path, name) });
      expect(reply.status).toBe(404);
      expect(await reply.json()).toEqual({ error: "Folder not found." });
    }
  });
});

describe("Workspace API Routes", () => {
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
      auditLogger: {} as any,
    };
  });

  afterEach(() => {
    db.close();
  });

  test("neither creating nor editing a workspace accepts a file as a folder", async () => {
    db.createWorkspace({ id: "ws", name: "Original", path: process.cwd() });
    const request = (method: string, path: string) =>
      new Request("http://localhost/workspaces", {
        method,
        body: JSON.stringify({ name: "Other", path }),
      });
    for (const path of [import.meta.path, "relative", "/tmp/../tmp", "/tmp\n"]) {
      expect((await handleCreateWorkspace(request("POST", path), ctx)).status).toBe(400);
      expect((await handleUpdateWorkspace(request("PUT", path), ctx, "ws")).status).toBe(400);
    }
    expect(db.listWorkspaces()).toHaveLength(1);
    expect(db.getWorkspace("ws")?.path).toBe(process.cwd());
  });

  test("POST /workspaces returns 409 for duplicate workspace name", async () => {
    const reqA = new Request("http://localhost/workspaces", {
      method: "POST",
      body: JSON.stringify({
        name: "shared-name",
        path: process.cwd(),
      }),
    });
    const resA = await handleCreateWorkspace(reqA, ctx);
    expect(resA.status).toBe(201);

    const reqB = new Request("http://localhost/workspaces", {
      method: "POST",
      body: JSON.stringify({
        name: "shared-name",
        path: "/tmp",
      }),
    });
    const resB = await handleCreateWorkspace(reqB, ctx);
    expect(resB.status).toBe(409);

    const body = await resB.json();
    expect(body.error).toContain("already exists");
  });

  test("PUT /workspaces/:id returns 422 when no updatable fields are provided", async () => {
    db.createWorkspace({
      id: "ws-empty-update",
      name: "Workspace 1",
      path: process.cwd(),
    });

    const req = new Request("http://localhost/workspaces/ws-empty-update", {
      method: "PUT",
      body: JSON.stringify({}),
    });

    const res = await handleUpdateWorkspace(req, ctx, "ws-empty-update");
    expect(res.status).toBe(422);

    const body = await res.json();
    expect(body.error).toContain("At least one field");
  });
});
