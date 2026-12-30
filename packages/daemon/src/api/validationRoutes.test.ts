import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { RouteContext } from "./routes";
import { handleValidateGit, handleValidateSession } from "./validationRoutes";

function runGit(cwd: string, args: string[]): void {
  const result = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    const stderr = result.stderr.toString().trim();
    throw new Error(`git ${args.join(" ")} failed: ${stderr}`);
  }
}

describe("Validation API Routes", () => {
  let tempDir: string;
  let repoDir: string;
  let nonRepoDir: string;
  let filePath: string;
  let ctx: RouteContext;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "codepiper-validation-routes-"));
    repoDir = path.join(tempDir, "repo");
    nonRepoDir = path.join(tempDir, "non-repo");
    filePath = path.join(tempDir, "not-a-dir.txt");
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(nonRepoDir, { recursive: true });
    fs.writeFileSync(filePath, "content");

    runGit(repoDir, ["init", "-b", "main"]);
    runGit(repoDir, ["config", "user.email", "test@example.com"]);
    runGit(repoDir, ["config", "user.name", "Test User"]);
    fs.writeFileSync(path.join(repoDir, "README.md"), "# Repo\n");
    runGit(repoDir, ["add", "README.md"]);
    runGit(repoDir, ["commit", "-m", "Initial commit"]);
    runGit(repoDir, ["branch", "feature-a"]);

    ctx = {
      db: {} as any,
      sessionManager: {} as any,
      eventBus: {} as any,
      policyEngine: {} as any,
    };
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  /** Text is sent as it is, anything else as JSON. */
  async function post(handler: typeof handleValidateGit, body: unknown) {
    const request = new Request("http://localhost/sessions/validate", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const response = await handler(request, ctx);
    return { status: response.status, body: await response.json() };
  }

  test("POST /sessions/validate rejects invalid body and missing cwd", async () => {
    expect((await post(handleValidateSession, "{broken")).status).toBe(400);
    expect((await post(handleValidateSession, {})).status).toBe(400);
  });

  test("POST /sessions/validate returns invalid for missing path and non-directory path", async () => {
    const missing = await post(handleValidateSession, {
      cwd: path.join(tempDir, "does-not-exist"),
    });
    expect(missing.status).toBe(200);
    expect(missing.body.valid).toBe(false);
    expect(missing.body.directoryExists).toBe(false);

    const file = await post(handleValidateSession, { cwd: filePath });
    expect(file.status).toBe(200);
    expect(file.body.valid).toBe(false);
    expect(file.body.directoryExists).toBe(true);
    expect(file.body.errors[0]).toContain("not a directory");
  });

  test("POST /sessions/validate includes git metadata and warns on uncommitted changes", async () => {
    fs.writeFileSync(path.join(repoDir, "untracked.txt"), "dirty\n");

    const { status, body } = await post(handleValidateSession, { cwd: repoDir });
    expect(status).toBe(200);
    expect(body.valid).toBe(true);
    expect(body.isGitRepo).toBe(true);
    expect(body.gitInfo).toBeDefined();
    expect(body.gitInfo.hasUncommittedChanges).toBe(true);
    expect(body.warnings).toContain("Repository has uncommitted changes");
  });

  test("POST /sessions/validate-git enforces required fields", async () => {
    for (const [field, fields] of [
      ["cwd", {}],
      ["branch", { cwd: repoDir }],
      ["createBranch", { cwd: repoDir, branch: "feature-a" }],
    ] as const) {
      const { status, body } = await post(handleValidateGit, fields);
      expect(status).toBe(400);
      expect(body.error).toBe(`Missing required field: ${field}`);
    }
  });

  test("POST /sessions/validate-git returns invalid for non-repo cwd", async () => {
    const { status, body } = await post(handleValidateGit, {
      cwd: nonRepoDir,
      branch: "feature-a",
      createBranch: false,
    });
    expect(status).toBe(200);
    expect(body.valid).toBe(false);
    expect(body.errors).toEqual(["Not a git repository"]);
  });

  test("preflights a single local revision before creation and leaves the checkout untouched", async () => {
    const validate = (overrides: Record<string, unknown>) =>
      post(handleValidateGit, {
        cwd: repoDir,
        branch: "propuesta/cálculo",
        createBranch: true,
        ...overrides,
      });
    expect((await validate({ keep: 1 })).status).toBe(400);
    expect((await validate({ createBranch: "false" })).status).toBe(400);
    expect((await validate({ createBranch: false, startPoint: "HEAD" })).status).toBe(400);
    const noBase = (await validate({ startPoint: "absent" })).body;
    expect(noBase.valid).toBe(false);
    expect(noBase.errors[0]).toContain("local commit");
    const ok = (await validate({ startPoint: "feature-a", keep: true })).body;
    expect(ok.valid).toBe(true);
    expect(ok.baseCommit).toMatch(/^[0-9a-f]{40,64}$/);
    expect(fs.existsSync(`${repoDir}-worktrees`)).toBe(false);
  });

  test("POST /sessions/validate-git validates createBranch and checked-out branch constraints", async () => {
    const existing = await post(handleValidateGit, {
      cwd: repoDir,
      branch: "feature-a",
      createBranch: true,
    });
    expect(existing.status).toBe(200);
    expect(existing.body.valid).toBe(false);
    expect(existing.body.errors[0]).toContain("Branch already exists");

    const checkedOut = await post(handleValidateGit, {
      cwd: repoDir,
      branch: "main",
      createBranch: false,
    });
    expect(checkedOut.status).toBe(200);
    expect(checkedOut.body.valid).toBe(false);
    expect(checkedOut.body.branchCheckedOut).toBe(true);
    expect(checkedOut.body.errors.join(" ")).toContain("already checked out");
  });
});
