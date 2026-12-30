import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Database } from "../db/db";
import {
  handleGitDiff,
  handleGitDiffStat,
  handleGitFile,
  handleGitFileRaw,
  handleGitLog,
  handleGitStage,
  handleGitStatus,
  handleGitUnstage,
  handleGitVersions,
} from "./gitRoutes";
import type { RouteContext } from "./routes";

function runGit(cwd: string, args: string[]) {
  const result = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    const stderr = result.stderr.toString().trim();
    throw new Error(`git ${args.join(" ")} failed: ${stderr}`);
  }
  return result.stdout.toString().trim();
}

describe("Git API Routes", () => {
  let db: Database;
  let ctx: RouteContext;
  let tempDir: string;
  let repoDir: string;
  let nonRepoDir: string;

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "codepiper-git-routes-"));
    repoDir = path.join(tempDir, "repo");
    nonRepoDir = path.join(tempDir, "plain");
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(nonRepoDir, { recursive: true });

    runGit(repoDir, ["init", "-b", "main"]);
    runGit(repoDir, ["config", "user.email", "test@example.com"]);
    runGit(repoDir, ["config", "user.name", "Test User"]);

    fs.writeFileSync(path.join(repoDir, "README.md"), "# Test\n");
    runGit(repoDir, ["add", "README.md"]);
    runGit(repoDir, ["commit", "-m", "Initial commit"]);

    db = new Database(":memory:");
    await db.init();
    db.createSession({
      id: "repo-session",
      provider: "claude-code",
      cwd: repoDir,
      status: "RUNNING",
    });
    db.createSession({
      id: "plain-session",
      provider: "claude-code",
      cwd: nonRepoDir,
      status: "RUNNING",
    });

    ctx = {
      db,
      sessionManager: { getSession: mock(() => undefined) } as any,
      eventBus: {} as any,
      policyEngine: {} as any,
      auditLogger: {} as any,
    };
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test("GET /sessions/:id/git/status returns 404 for missing session", async () => {
    const response = await handleGitStatus(
      new Request("http://localhost/git/status"),
      ctx,
      "missing"
    );
    expect(response.status).toBe(404);
    const body = await response.json();
    expect(body.error).toContain("Session not found");
  });

  test("GET /sessions/:id/git/status returns 400 for non-git session cwd", async () => {
    const response = await handleGitStatus(
      new Request("http://localhost/sessions/plain-session/git/status"),
      ctx,
      "plain-session"
    );
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toContain("not a git repository");
  });

  test("GET /sessions/:id/git/status returns branch and status for git repository", async () => {
    const response = await handleGitStatus(
      new Request("http://localhost/sessions/repo-session/git/status"),
      ctx,
      "repo-session"
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(typeof body.branch).toBe("string");
    expect(body.status).toBeDefined();
  });

  test("GET /sessions/:id/git/log returns log entries", async () => {
    const response = await handleGitLog(
      new Request("http://localhost/sessions/repo-session/git/log?limit=5"),
      ctx,
      "repo-session"
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(Array.isArray(body.log)).toBe(true);
    expect(body.log.length).toBeGreaterThan(0);
  });

  test("GET /sessions/:id/git/diff rejects invalid commit ref", async () => {
    const response = await handleGitDiff(
      new Request("http://localhost/sessions/repo-session/git/diff?commit=HEAD;rm+-rf+/"),
      ctx,
      "repo-session"
    );
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toContain("Invalid git ref");
  });

  test("GET /sessions/:id/git/file rejects missing required query params", async () => {
    const response = await handleGitFile(
      new Request("http://localhost/sessions/repo-session/git/file"),
      ctx,
      "repo-session"
    );
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toContain("Missing required query params");
  });

  test("GET /sessions/:id/git/file-raw returns raw bytes for valid path", async () => {
    const response = await handleGitFileRaw(
      new Request("http://localhost/sessions/repo-session/git/file-raw?ref=HEAD&path=README.md"),
      ctx,
      "repo-session"
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-cache");
    expect(response.headers.get("Content-Type")).toBe("application/octet-stream");
    const text = await response.text();
    expect(text).toContain("# Test");
  });

  test("GET /sessions/:id/git/diff-stat requires ref when base is not provided", async () => {
    const response = await handleGitDiffStat(
      new Request("http://localhost/sessions/repo-session/git/diff-stat"),
      ctx,
      "repo-session"
    );
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toContain("Missing required query param: ref");
  });

  test("POST /sessions/:id/git/stage validates JSON body", async () => {
    const response = await handleGitStage(
      new Request("http://localhost/sessions/repo-session/git/stage", {
        method: "POST",
        body: "{invalid-json",
      }),
      ctx,
      "repo-session"
    );
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toContain("Invalid JSON");
  });

  test("POST /sessions/:id/git/stage and /git/unstage stage and unstage tracked file paths", async () => {
    fs.writeFileSync(path.join(repoDir, "feature.ts"), "export const x = 1;\n");

    const stageResponse = await handleGitStage(
      new Request("http://localhost/sessions/repo-session/git/stage", {
        method: "POST",
        body: JSON.stringify({ paths: ["feature.ts"] }),
      }),
      ctx,
      "repo-session"
    );
    expect(stageResponse.status).toBe(200);

    const stagedStatus = Bun.spawnSync(["git", "status", "--short"], { cwd: repoDir });
    expect(stagedStatus.stdout.toString()).toContain("A  feature.ts");

    const unstageResponse = await handleGitUnstage(
      new Request("http://localhost/sessions/repo-session/git/unstage", {
        method: "POST",
        body: JSON.stringify({ paths: ["feature.ts"] }),
      }),
      ctx,
      "repo-session"
    );
    expect(unstageResponse.status).toBe(200);

    const unstagedStatus = Bun.spawnSync(["git", "status", "--short"], { cwd: repoDir });
    expect(unstagedStatus.stdout.toString()).toContain("?? feature.ts");
  });

  function request(route: string, params: Record<string, string> = {}) {
    return new Request(
      `http://localhost/sessions/repo-session/git/${route}?${new URLSearchParams(params)}`
    );
  }

  test("uses the exact root and merge base for committed review across diverged branches", async () => {
    const initial = await (
      await handleGitDiffStat(request("diff-stat", { ref: "HEAD" }), ctx, "repo-session")
    ).json();
    expect(initial.originalRef).toBeNull();
    expect(initial.modifiedRef).toMatch(/^[0-9a-f]{40,64}$/);
    expect(initial.files).toEqual([{ path: "README.md", status: "A", additions: 1, deletions: 0 }]);
    runGit(repoDir, ["branch", "topic"]);
    fs.writeFileSync(path.join(repoDir, "main-only"), "unrelated\n");
    runGit(repoDir, ["add", "."]);
    runGit(repoDir, ["commit", "-m", "advance base"]);
    runGit(repoDir, ["checkout", "topic"]);
    const renamed = "å → [work]\tnew\nfile.md ";
    runGit(repoDir, ["mv", "README.md", renamed]);
    const status = await (await handleGitStatus(request("status"), ctx, "repo-session")).json();
    expect(status.head).toBe(initial.modifiedRef);
    expect(status.status[0]).toMatchObject({
      path: renamed,
      origPath: "README.md",
      isRenamed: true,
    });
    fs.writeFileSync(path.join(repoDir, "image.png"), Uint8Array.of(0, 9, 19));
    runGit(repoDir, ["add", "."]);
    runGit(repoDir, ["commit", "-m", "rename on topic"]);
    const result = await (
      await handleGitDiffStat(request("diff-stat", { base: "main" }), ctx, "repo-session")
    ).json();
    expect(result.originalRef).toBe(initial.modifiedRef);
    expect(result.modifiedRef).not.toBe(initial.modifiedRef);
    expect(result.files).toHaveLength(2);
    expect(result.files).toContainEqual({
      path: renamed,
      origPath: "README.md",
      status: "R",
      additions: 0,
      deletions: 0,
    });
    expect(result.files).toContainEqual({
      path: "image.png",
      status: "A",
      binary: true,
      additions: 0,
      deletions: 0,
    });
    const content = await (
      await handleGitFile(
        request("file", { ref: result.modifiedRef, path: renamed }),
        ctx,
        "repo-session"
      )
    ).json();
    expect(content.content).toBe("# Test\n");
    runGit(repoDir, ["rm", renamed]);
    runGit(repoDir, ["commit", "-m", "remove on topic"]);
    const deleted = await (
      await handleGitDiffStat(request("diff-stat", { ref: "HEAD" }), ctx, "repo-session")
    ).json();
    expect(deleted.originalRef).toBe(result.modifiedRef);
    expect(deleted.files[0]).toMatchObject({ path: renamed, status: "D", deletions: 1 });
  });

  test("reads HEAD, the index and working bytes separately even from a nested cwd", async () => {
    const cwd = path.join(repoDir, "src");
    fs.mkdirSync(cwd);
    db.createSession({ id: "nested", provider: "codex", cwd, status: "RUNNING" });
    const name = "README.md";
    const staged = "staged  \r\n\r\n";
    const working = "\ufeffworking \n\n";
    fs.writeFileSync(path.join(repoDir, name), staged);
    runGit(repoDir, ["add", name]);
    fs.writeFileSync(path.join(repoDir, name), working);
    for (const [ref, content] of Object.entries({
      HEAD: "# Test\n",
      INDEX: staged,
      WORKING_TREE: working,
    })) {
      const file = request("file", { ref, path: name });
      expect(await (await handleGitFile(file, ctx, "nested")).json()).toMatchObject({ content });
      const raw = await handleGitFileRaw(file, ctx, "nested");
      expect(await raw.bytes()).toEqual(new TextEncoder().encode(content));
    }
  });

  test("reads binary images as bytes, bounds file reads and ignores paths outside the checkout", async () => {
    const bytes = Uint8Array.of(1, 0, 3, 4);
    fs.writeFileSync(path.join(repoDir, "icon.png"), bytes);
    fs.writeFileSync(path.join(repoDir, "too-big"), new Uint8Array(2 * 1024 * 1024 + 1));
    fs.writeFileSync(path.join(nonRepoDir, "outside"), "dummy");
    fs.symlinkSync(nonRepoDir, path.join(repoDir, "linked-dir"));
    fs.writeFileSync(path.join(repoDir, ".gitignore"), "ignored\n");
    fs.writeFileSync(path.join(repoDir, "ignored"), "hidden");
    for (const [name, code] of Object.entries({
      "icon.png": 415,
      "too-big": 413,
      "linked-dir/outside": 404,
      ".git/config": 400,
      "src/../README.md": 400,
      missing: 404,
      ignored: 404,
    })) {
      const response = await handleGitFile(
        request("file", { ref: "WORKING_TREE", path: name }),
        ctx,
        "repo-session"
      );
      expect(response.status).toBe(code);
    }
    const result = await handleGitFileRaw(
      request("file-raw", { ref: "WORKING_TREE", path: "icon.png" }),
      ctx,
      "repo-session"
    );
    expect(result.headers.get("content-type")).toBe("image/png");
    expect(await result.bytes()).toEqual(bytes);
    expect(
      (await handleGitDiffStat(request("diff-stat", { ref: "--help" }), ctx, "repo-session")).status
    ).toBe(400);
    expect(
      (await handleGitDiffStat(request("diff-stat", { ref: "missing" }), ctx, "repo-session"))
        .status
    ).toBe(422);
  });

  test("stages literal names and handles an empty repository", async () => {
    runGit(nonRepoDir, ["init", "-b", "new-branch"]);
    for (const name of ["[one].ts", "o.ts"])
      fs.writeFileSync(path.join(nonRepoDir, name), "value\n");
    const post = () =>
      new Request("http://localhost/", {
        method: "POST",
        body: JSON.stringify({ paths: ["[one].ts"] }),
      });
    expect((await handleGitStage(post(), ctx, "plain-session")).status).toBe(200);
    const body = await (await handleGitStatus(request("status"), ctx, "plain-session")).json();
    expect(body.branch).toBe("new-branch");
    expect(body.head).toBeUndefined();
    expect(body.status[0]).toMatchObject({ path: "[one].ts", indexStatus: "A" });
    expect(body.status[1]).toMatchObject({ path: "o.ts", isUntracked: true });
    expect(await (await handleGitLog(request("log"), ctx, "plain-session")).json()).toEqual({
      log: [],
    });
    expect((await handleGitUnstage(post(), ctx, "plain-session")).status).toBe(200);
    const after = await (await handleGitStatus(request("status"), ctx, "plain-session")).json();
    expect(after.status.every((row: { isUntracked: boolean }) => row.isUntracked)).toBe(true);
  });

  const send = (body: object) =>
    new Request("http://localhost/", { method: "POST", body: JSON.stringify(body) });
  const staged = () =>
    Bun.spawnSync(["git", "diff", "--cached", "--name-only"], { cwd: repoDir }).stdout.toString();
  const read = async (ref: string, file: string) =>
    (await handleGitFile(request("file", { ref, path: file }), ctx, "repo-session")).json();

  test("stages exactly what was read, or nothing", async () => {
    const readme = path.join(repoDir, "README.md");
    fs.writeFileSync(readme, "read\n");
    fs.writeFileSync(path.join(repoDir, "other.ts"), "export {};\n");
    const { hash } = await read("WORKING_TREE", "README.md");
    fs.writeFileSync(readme, "swap\n");
    const body = { paths: ["other.ts", "README.md"], expected: { "README.md": hash } };

    const refused = await handleGitStage(send(body), ctx, "repo-session");
    expect(refused.status).toBe(409);
    expect((await refused.json()).changed).toEqual(["README.md"]);
    expect(staged()).toBe("");
    expect(fs.existsSync(path.join(repoDir, ".git/index.lock"))).toBe(false);

    fs.writeFileSync(readme, "read\n");
    expect((await handleGitStage(send(body), ctx, "repo-session")).status).toBe(200);
    expect(staged()).toBe("README.md\nother.ts\n");
    expect((await read("INDEX", "README.md")).content).toBe("read\n");

    fs.rmSync(readme);
    const deletion = { paths: ["README.md"], expected: { "README.md": null } };
    expect((await handleGitStage(send(deletion), ctx, "repo-session")).status).toBe(200);
    fs.writeFileSync(readme, "back\n");
    expect((await handleGitStage(send(deletion), ctx, "repo-session")).status).toBe(409);
    expect(
      (await handleGitStage(send({ ...body, expected: { x: hash } }), ctx, "repo-session")).status
    ).toBe(400);
  });

  test("leaves the lock of another Git command alone", async () => {
    const lock = path.join(repoDir, ".git/index.lock");
    fs.writeFileSync(lock, "");
    fs.writeFileSync(path.join(repoDir, "README.md"), "read\n");
    const { hash } = await read("WORKING_TREE", "README.md");
    const body = { paths: ["README.md"], expected: { "README.md": hash } };
    expect((await handleGitStage(send(body), ctx, "repo-session")).status).toBe(500);
    expect(fs.existsSync(lock)).toBe(true);
  });

  test("gives one hash per file that matches the file route, in one request", async () => {
    const write = (name: string, text: string) => fs.writeFileSync(path.join(repoDir, name), text);
    write("old name.ts", "a\nb\nc\nd\ne\n");
    write("moved", "1\n2\n3\n4\n5\n");
    write("deleted", "x");
    fs.symlinkSync("README.md", path.join(repoDir, "link"));
    runGit(repoDir, ["add", "."]);
    runGit(repoDir, ["commit", "-m", "more"]);
    runGit(repoDir, ["mv", "old name.ts", "new name.ts"]);
    fs.renameSync(path.join(repoDir, "moved"), path.join(repoDir, "elsewhere"));
    runGit(repoDir, ["add", "-N", "elsewhere"]);
    write("README.md", "staged");
    runGit(repoDir, ["add", "README.md"]);
    write("README.md", "on disk");
    write("tab\tname", "new");
    fs.rmSync(path.join(repoDir, "deleted"));
    fs.rmSync(path.join(repoDir, "link"));
    fs.symlinkSync(path.join(nonRepoDir, "outside"), path.join(repoDir, "link"));

    const paths = ["README.md", "new name.ts", "elsewhere", "tab\tname", "deleted", "link"];
    const { status, branch } = await (
      await handleGitVersions(send({ paths }), ctx, "repo-session")
    ).json();
    expect(branch).toBe("main");
    expect(status.map((entry: { path: string }) => entry.path).sort()).toEqual(paths.sort());
    for (const entry of status) {
      const { path: name, origPath = name, headHash, indexHash, workTreeHash } = entry;
      if (headHash) expect(headHash).toBe((await read("HEAD", origPath)).hash);
      const inIndex = entry.workTreeStatus === "R" ? origPath : name;
      if (indexHash) expect(indexHash).toBe((await read("INDEX", inIndex)).hash);
      expect(workTreeHash).toBe((await read("WORKING_TREE", name)).hash ?? null);
    }
    const nested = path.join(repoDir, "nested");
    fs.mkdirSync(nested);
    runGit(nested, ["init", "-q"]);
    const commit = (id: string) => {
      const author = ["-c", "user.name=a", "-c", "user.email=a@example.com"];
      runGit(nested, [...author, "commit", "--allow-empty", "-qm", id]);
      return runGit(nested, ["rev-parse", "HEAD"]);
    };
    commit("one");
    runGit(repoDir, ["add", "nested"]);
    const second = commit("two");
    const reply = await handleGitVersions(send({ paths: ["nested"] }), ctx, "repo-session");
    const submodule = (await reply.json()).status.find(
      (entry: { path: string }) => entry.path === "nested"
    );
    expect(submodule.workTreeHash).toBe(second);
    expect(await read("WORKING_TREE", "nested")).toEqual({
      content: `Subproject commit ${second}\n`,
      hash: second,
    });
    expect((await read("INDEX", "nested")).hash).toBe(submodule.indexHash);
    const link = await read("WORKING_TREE", "link");
    expect(link).toMatchObject({ link: true, content: path.join(nonRepoDir, "outside") });
    expect(await read("HEAD", "link")).toMatchObject({ link: true, content: "README.md" });

    const stamp = async () => {
      const reply = await handleGitStatus(request("status"), ctx, "repo-session");
      const { status } = await reply.json();
      const entry = status.find((item: { path: string }) => item.path === "README.md");
      expect(entry.workTreeHash).toBeUndefined();
      return entry.stamp;
    };
    const before = await stamp();
    expect(await stamp()).toBe(before);
    write("README.md", "on dis2");
    expect(await stamp()).not.toBe(before);
  }, 15000);
});
