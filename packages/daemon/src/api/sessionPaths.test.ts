import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RouteContext } from "./routes";
import { handleSessionPaths } from "./workspaceRoutes";

describe("POST /sessions/:id/paths", () => {
  let base: string;
  let cwd: string;
  const sessionId = "active";
  const bodyText = "The browser only needs the name.";

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "cp-paths-"));
    cwd = join(base, "Café receipts");
    mkdirSync(cwd);
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  function git(...args: string[]) {
    const result = Bun.spawnSync(["git", ...args], { cwd: base });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  }

  function file(path: string) {
    writeFileSync(join(cwd, path), bodyText);
  }

  function list(
    body: unknown = {},
    options: { id?: string; metadata?: unknown; signal?: AbortSignal } = {}
  ) {
    const request = new Request("http://localhost/sessions/active/paths", {
      method: "POST",
      body: JSON.stringify(body),
      signal: options.signal,
    });
    const ctx = {
      sessionManager: {
        getSession: (id: string) => id === sessionId && { id, cwd, metadata: options.metadata },
      },
      db: { getSession: () => undefined },
    } as unknown as RouteContext;
    return handleSessionPaths(request, ctx, options.id ?? sessionId);
  }

  test("uses the session subfolder, includes new work, and never returns file contents", async () => {
    git("init", "-q");
    writeFileSync(join(base, "outside.ts"), bodyText);
    writeFileSync(join(base, ".gitignore"), "*.log\nbuild/\n.env\n");
    mkdirSync(join(cwd, "app"));
    mkdirSync(join(cwd, "build"));
    file("app/totals.ts");
    file("deleted.ts");
    git("add", ".");
    rmSync(join(cwd, "deleted.ts"));
    file("app/draft totals.ts");
    file("app/debug.log");
    file(".env");
    file("build/output.ts");
    file("totals.ts");
    symlinkSync("../outside.ts", join(cwd, "link.ts"));
    const root = await list();
    expect(root.headers.get("cache-control")).toBe("no-store");
    expect(await root.json()).toEqual({
      git: true,
      paths: ["app/", "totals.ts"],
      nextOffset: null,
    });
    const search = await list({ query: "TOTALS.TS" });
    expect(await search.json()).toEqual({
      git: true,
      paths: ["totals.ts", "app/totals.ts", "app/draft totals.ts"],
      nextOffset: null,
    });
    expect((await (await list({ directory: "app", query: "totals app" })).json()).paths).toEqual(
      []
    );
    expect((await (await list({ directory: "app" })).json()).paths).toEqual([
      "app/draft totals.ts",
      "app/totals.ts",
    ]);
    expect((await (await list({ query: "totals app" })).json()).paths).toEqual([
      "app/draft totals.ts",
      "app/totals.ts",
    ]);
    expect((await (await list({ directory: "build" })).json()).paths).toEqual([]);
  });

  test("handles literal Git paths, composed names and folders reached by a link", async () => {
    git("init", "-q");
    mkdirSync(join(cwd, "[draft]"));
    file("[draft]/Café 税.ts");
    file("a\nsecond line");
    file("unsafe\u202e.ts");
    symlinkSync(cwd, join(base, "alias"));
    cwd = join(base, "alias");
    const page = await list({ directory: "[draft]", query: "cafe\u0301" });
    expect(page.status).toBe(200);
    expect((await page.json()).paths.map((path: string) => path.normalize())).toEqual([
      "[draft]/Café 税.ts",
    ]);
    expect((await (await list()).json()).paths).toEqual(["[draft]/"]);
  });

  test("searches across pages in natural order", async () => {
    git("init", "-q");
    for (let i = 1; i <= 31; i++) file(`line ${i}.ts`);
    const first = await (await list()).json();
    expect(first.paths).toHaveLength(30);
    expect(first.paths[1]).toBe("line 2.ts");
    expect(first.nextOffset).toBe(30);
    const last = await (await list({ offset: first.nextOffset })).json();
    expect(last.paths).toEqual(["line 31.ts"]);
    expect(last.nextOffset).toBeNull();
    expect((await (await list({ query: "31" })).json()).paths).toEqual(last.paths);
  });

  test("a search can open matching folders, even when only files appear in the Git index", async () => {
    git("init", "-q");
    mkdirSync(join(cwd, "lib/taxes/rates"), { recursive: true });
    file("lib/taxes/rates/base.csv");
    file("lib/taxes/rates/eu.csv");
    git("add", ".");
    expect((await (await list({ query: "taxes" })).json()).paths).toEqual([
      "lib/taxes/",
      "lib/taxes/rates/",
      "lib/taxes/rates/base.csv",
      "lib/taxes/rates/eu.csv",
    ]);
    expect((await (await list({ directory: "lib", query: "rates eu" })).json()).paths).toEqual([
      "lib/taxes/rates/eu.csv",
    ]);
  });

  test("only reads the chosen level of an ordinary folder", async () => {
    mkdirSync(join(cwd, "notes"));
    file("notes/private.txt");
    file("summary.txt");
    file(".env");
    symlinkSync("notes", join(cwd, "shortcut"));
    symlinkSync("notes/private.txt", join(cwd, "copy"));
    expect(await (await list()).json()).toEqual({
      git: false,
      paths: ["notes/", "summary.txt"],
      nextOffset: null,
    });
    expect((await (await list({ query: "private" })).json()).paths).toEqual([]);
    expect((await (await list({ directory: "notes" })).json()).paths).toEqual([
      "notes/private.txt",
    ]);
    expect((await list({ directory: "shortcut" })).status).toBe(404);
    expect((await list({ directory: "summary.txt" })).status).toBe(404);
  });

  test("refuses replaced parents and unverified checkouts", async () => {
    git("init", "-q");
    mkdirSync(join(cwd, "src"));
    file("src/demo");
    git("add", ".");
    rmSync(join(cwd, "src"), { recursive: true });
    mkdirSync(join(base, "other"));
    writeFileSync(join(base, "other", "demo"), bodyText);
    symlinkSync("../other", join(cwd, "src"));
    expect((await list({ directory: "src" })).status).toBe(404);
    expect((await (await list({ query: "demo" })).json()).paths).toEqual([]);
    expect((await list({}, { metadata: { worktree: {} } })).status).toBe(409);
  });

  test("refuses unknown sessions and invalid search parameters", async () => {
    expect((await list({}, { id: "gone" })).status).toBe(404);
    for (const body of [
      null,
      [],
      { cwd: "/tmp" },
      { directory: "/tmp" },
      { directory: "../other" },
      { directory: "dir/../other" },
      { directory: ".git" },
      { directory: "a/b/" },
      { directory: "bad\nname" },
      { directory: 1 },
      { query: false },
      { query: "x".repeat(1025) },
      { offset: -1 },
      { offset: 0.25 },
      { offset: "31" },
    ]) {
      const response = await list(body);
      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect((await list({}, { signal: AbortSignal.abort() })).status).toBe(503);
    rmSync(cwd, { recursive: true });
    expect((await list()).status).toBe(404);
  });
});
