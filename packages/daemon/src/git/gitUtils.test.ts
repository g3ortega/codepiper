import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { GitUtils, validateFilePath, validateGitRef } from "./gitUtils";

describe("GitUtils", () => {
  let repoDir: string;
  let tempDir: string;
  const createdWorktrees: string[] = [];

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitutils-test-"));
    repoDir = path.join(tempDir, "test-repo");
    fs.mkdirSync(repoDir, { recursive: true });

    Bun.spawnSync(["git", "init", "-b", "main"], { cwd: repoDir });
    Bun.spawnSync(["git", "config", "user.email", "test@test.com"], { cwd: repoDir });
    Bun.spawnSync(["git", "config", "user.name", "Test User"], { cwd: repoDir });

    fs.writeFileSync(path.join(repoDir, "README.md"), "# Test Repo\n");
    Bun.spawnSync(["git", "add", "README.md"], { cwd: repoDir });
    Bun.spawnSync(["git", "commit", "-m", "Initial commit"], { cwd: repoDir });

    Bun.spawnSync(["git", "branch", "test-branch"], { cwd: repoDir });
  });

  afterAll(() => {
    // Clean up worktrees first (git requires this before removing repo)
    for (const wt of createdWorktrees) {
      try {
        Bun.spawnSync(["git", "-C", repoDir, "worktree", "remove", "--force", wt]);
      } catch {
        // Best effort cleanup
      }
    }

    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  describe("isGitRepo", () => {
    test("returns true for a git repository", async () => {
      const result = await GitUtils.isGitRepo(repoDir);
      expect(result).toBe(true);
    });

    test("returns false for a non-repo directory", async () => {
      const nonRepoDir = path.join(tempDir, "not-a-repo");
      fs.mkdirSync(nonRepoDir, { recursive: true });
      const result = await GitUtils.isGitRepo(nonRepoDir);
      expect(result).toBe(false);
    });
  });

  describe("getRepoRoot", () => {
    test("returns the root directory of the repo", async () => {
      const root = await GitUtils.getRepoRoot(repoDir);
      // Resolve both to handle symlinks (e.g., /tmp -> /private/tmp on macOS)
      expect(fs.realpathSync(root)).toBe(fs.realpathSync(repoDir));
    });

    test("returns root from a subdirectory", async () => {
      const subDir = path.join(repoDir, "sub", "dir");
      fs.mkdirSync(subDir, { recursive: true });
      const root = await GitUtils.getRepoRoot(subDir);
      expect(fs.realpathSync(root)).toBe(fs.realpathSync(repoDir));
    });

    test("throws for a non-repo directory", async () => {
      const nonRepoDir = path.join(tempDir, "no-repo-root");
      fs.mkdirSync(nonRepoDir, { recursive: true });
      await expect(GitUtils.getRepoRoot(nonRepoDir)).rejects.toThrow("Failed to get repo root");
    });
  });

  describe("getCurrentBranch", () => {
    test("returns the current branch name", async () => {
      const branch = await GitUtils.getCurrentBranch(repoDir);
      expect(branch).toBe("main");
    });
  });

  describe("listBranches", () => {
    test("returns all local branches", async () => {
      const branches = await GitUtils.listBranches(repoDir);
      expect(branches).toContain("main");
      expect(branches).toContain("test-branch");
      expect(branches.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe("branchExists", () => {
    test("returns true for an existing branch", async () => {
      const exists = await GitUtils.branchExists(repoDir, "main");
      expect(exists).toBe(true);
    });

    test("returns true for test-branch", async () => {
      const exists = await GitUtils.branchExists(repoDir, "test-branch");
      expect(exists).toBe(true);
    });

    test("returns false for a nonexistent branch", async () => {
      const exists = await GitUtils.branchExists(repoDir, "nonexistent-branch");
      expect(exists).toBe(false);
    });
  });

  describe("isBranchCheckedOut", () => {
    test("detects that main branch is checked out", async () => {
      const result = await GitUtils.isBranchCheckedOut(repoDir, "main");
      expect(result.checkedOut).toBe(true);
      expect(result.worktreePath).toBeDefined();
    });

    test("detects that test-branch is not checked out", async () => {
      const result = await GitUtils.isBranchCheckedOut(repoDir, "test-branch");
      expect(result.checkedOut).toBe(false);
      expect(result.worktreePath).toBeUndefined();
    });

    test("returns false for nonexistent branch", async () => {
      const result = await GitUtils.isBranchCheckedOut(repoDir, "does-not-exist");
      expect(result.checkedOut).toBe(false);
    });
  });

  describe("hasUncommittedChanges", () => {
    test("returns false when working tree is clean", async () => {
      const dirty = await GitUtils.hasUncommittedChanges(repoDir);
      expect(dirty).toBe(false);
    });

    test("returns true after creating an untracked file", async () => {
      const filePath = path.join(repoDir, "untracked.txt");
      fs.writeFileSync(filePath, "untracked content\n");

      try {
        const dirty = await GitUtils.hasUncommittedChanges(repoDir);
        expect(dirty).toBe(true);
      } finally {
        fs.unlinkSync(filePath);
      }
    });

    test("returns true after modifying a tracked file", async () => {
      const filePath = path.join(repoDir, "README.md");
      const original = fs.readFileSync(filePath, "utf-8");
      fs.writeFileSync(filePath, `${original}\nModified\n`);

      try {
        const dirty = await GitUtils.hasUncommittedChanges(repoDir);
        expect(dirty).toBe(true);
      } finally {
        fs.writeFileSync(filePath, original);
      }
    });
  });

  describe("createWorktree and removeWorktree", () => {
    test("creates a worktree for an existing branch", async () => {
      const worktreePath = path.join(tempDir, "wt-existing-branch");
      createdWorktrees.push(worktreePath);

      await GitUtils.createWorktree({
        repoPath: repoDir,
        worktreePath,
        branch: "test-branch",
        createBranch: false,
      });

      expect(fs.existsSync(worktreePath)).toBe(true);
      expect(fs.existsSync(path.join(worktreePath, "README.md"))).toBe(true);

      const result = await GitUtils.isBranchCheckedOut(repoDir, "test-branch");
      expect(result.checkedOut).toBe(true);
    });

    test("removes a worktree", async () => {
      const worktreePath = path.join(tempDir, "wt-to-remove");
      const branchName = "branch-for-remove-test";

      await GitUtils.createWorktree({
        repoPath: repoDir,
        worktreePath,
        branch: branchName,
        createBranch: true,
      });
      createdWorktrees.push(worktreePath);

      expect(fs.existsSync(worktreePath)).toBe(true);

      await GitUtils.removeWorktree(repoDir, worktreePath);

      expect(fs.existsSync(worktreePath)).toBe(false);
    });

    test("force removes a worktree with modifications", async () => {
      const worktreePath = path.join(tempDir, "wt-force-remove");
      const branchName = "branch-for-force-remove";

      await GitUtils.createWorktree({
        repoPath: repoDir,
        worktreePath,
        branch: branchName,
        createBranch: true,
      });
      createdWorktrees.push(worktreePath);

      fs.writeFileSync(path.join(worktreePath, "dirty.txt"), "dirty\n");
      Bun.spawnSync(["git", "add", "dirty.txt"], { cwd: worktreePath });

      await expect(GitUtils.removeWorktree(repoDir, worktreePath, false)).rejects.toThrow();

      await GitUtils.removeWorktree(repoDir, worktreePath, true);
      expect(fs.existsSync(worktreePath)).toBe(false);
    });
  });

  describe("createWorktree with createBranch", () => {
    test("creates a new branch and worktree", async () => {
      const worktreePath = path.join(tempDir, "wt-new-branch");
      const newBranch = "feature-from-worktree";
      createdWorktrees.push(worktreePath);

      await GitUtils.createWorktree({
        repoPath: repoDir,
        worktreePath,
        branch: newBranch,
        createBranch: true,
      });

      const exists = await GitUtils.branchExists(repoDir, newBranch);
      expect(exists).toBe(true);

      expect(fs.existsSync(worktreePath)).toBe(true);
      expect(fs.existsSync(path.join(worktreePath, "README.md"))).toBe(true);

      const result = await GitUtils.isBranchCheckedOut(repoDir, newBranch);
      expect(result.checkedOut).toBe(true);
      const wtPath = result.worktreePath ?? "";
      expect(fs.realpathSync(wtPath)).toBe(fs.realpathSync(worktreePath));
    });

    test("creates a new branch from a specific start point", async () => {
      const worktreePath = path.join(tempDir, "wt-start-point");
      const newBranch = "feature-from-startpoint";
      createdWorktrees.push(worktreePath);

      await GitUtils.createWorktree({
        repoPath: repoDir,
        worktreePath,
        branch: newBranch,
        createBranch: true,
        startPoint: "main",
      });

      const exists = await GitUtils.branchExists(repoDir, newBranch);
      expect(exists).toBe(true);
      expect(fs.existsSync(worktreePath)).toBe(true);
    });

    for (const branch of ["does-not-exist", "tag-only"]) {
      test(`rejects ${branch} before creating an existing-branch worktree`, async () => {
        if (branch === "tag-only") {
          expect(Bun.spawnSync(["git", "tag", branch], { cwd: repoDir }).exitCode).toBe(0);
        }
        const worktreePath = path.join(tempDir, `wt-${branch}`);
        createdWorktrees.push(worktreePath);
        await expect(
          GitUtils.createWorktree({ repoPath: repoDir, worktreePath, branch, createBranch: false })
        ).rejects.toThrow("Existing local branch required");
        expect(fs.existsSync(worktreePath)).toBe(false);
        expect(await GitUtils.branchExists(repoDir, branch)).toBe(false);
      });
    }
  });

  describe("getWorktreePath", () => {
    test("generates correct path from repo root", () => {
      const sessionId = "abc-123-def";
      const result = GitUtils.getWorktreePath("/home/user/projects/myrepo", sessionId);
      expect(result).toBe("/home/user/projects/myrepo-worktrees/abc-123-def");
    });

    test("handles nested repo paths", () => {
      const sessionId = "session-456";
      const result = GitUtils.getWorktreePath("/opt/repos/org/project", sessionId);
      expect(result).toBe("/opt/repos/org/project-worktrees/session-456");
    });

    test("handles trailing slash in repo path", () => {
      const sessionId = "sess-789";
      const result = GitUtils.getWorktreePath("/home/user/repo", sessionId);
      expect(result).toBe("/home/user/repo-worktrees/sess-789");
    });
  });
});

describe("reviewing a checkout", () => {
  let dir: string;
  const at = (file: string) => path.join(dir, file);
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), text);
  };
  const git = (...args: string[]) => {
    const author = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
    const result = Bun.spawnSync(["git", "-C", dir, ...author, ...args]);
    if (result.exitCode) throw new Error(result.stderr.toString());
    return result.stdout.toString();
  };
  const commit = (files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) write(file, text);
    git("add", ".");
    git("commit", "-qm", "saved");
  };
  const hash = async (file: string) =>
    (await GitUtils.getFileAtRef(dir, "WORKING_TREE", file)).hash;

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gitutils-review-")));
    git("init", "-qb", "main");
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test("staging a file keeps an edit listed that was made in the second of the last staging", async () => {
    commit({ "early.txt": "0\n", "read.txt": "old\n" });
    git("config", "core.trustctime", "false");
    const second = 1_700_000_000;
    const edit = (text: string) => {
      write("early.txt", text);
      fs.utimesSync(at("early.txt"), second, second);
    };
    edit("1\n");
    git("add", "early.txt");
    edit("2\n");
    fs.utimesSync(at(".git/index"), second, second);
    write("read.txt", "new\n");
    // Without this option, `git status` would repair the index before the test.
    const status = git("--no-optional-locks", "status", "--porcelain");
    expect(status).toBe("MM early.txt\n M read.txt\n");

    await GitUtils.stageFiles(dir, ["read.txt"], { "read.txt": await hash("read.txt") });
    expect(git("status", "--porcelain")).toBe("MM early.txt\nM  read.txt\n");
  });

  test("a stash that the user shows in git status is not a changed file", async () => {
    commit({ "a.txt": "1\n" });
    write("a.txt", "2\n");
    git("stash");
    git("config", "status.showStash", "true");
    expect(await GitUtils.getStatus(dir)).toEqual([]);
    expect(await GitUtils.hasWorktreeFiles(dir)).toBe(false);
    write("a.txt", "3\n");
    expect(await GitUtils.getStatus(dir)).toMatchObject([{ path: "a.txt", workTreeStatus: "M" }]);
    expect(await GitUtils.hasWorktreeFiles(dir)).toBe(true);
  });

  test("a folder that takes the name of a file is a deletion, and its files stay unstaged", async () => {
    commit({ name: "old\n" });
    fs.rmSync(at("name"));
    write("name/unread.txt", "unread\n");
    const status = await GitUtils.getStatus(dir, ["name"]);
    expect(status[0]).toMatchObject({ path: "name", workTreeStatus: "D", workTreeHash: null });
    await expect(GitUtils.getFileAtRef(dir, "WORKING_TREE", "name")).rejects.toThrow("not on disk");
    for (const expected of [undefined, { name: null }]) {
      await GitUtils.stageFiles(dir, ["name"], expected);
      expect(git("status", "--porcelain", "-uall")).toBe("D  name\n?? name/unread.txt\n");
      if (!expected) await expect(GitUtils.stageFiles(dir, ["name"])).rejects.toThrow("directory");
      expect(git("status", "--porcelain", "-uall")).toBe("D  name\n?? name/unread.txt\n");
      git("reset", "-q");
    }
  }, 15000);

  test("a file that became executable after it was read is not staged", async () => {
    commit({ "run.sh": "old\n" });
    write("run.sh", "new\n");
    const read = await hash("run.sh");
    fs.chmodSync(at("run.sh"), 0o755);
    const [entry] = await GitUtils.getStatus(dir, ["run.sh"]);
    expect(entry?.workTreeHash).toBe(`${read}+x`);
    const stage = (hash: string) => GitUtils.stageFiles(dir, ["run.sh"], { "run.sh": hash });
    await expect(stage(read)).rejects.toThrow("changed after you read them");
    expect(git("status", "--porcelain")).toBe(" M run.sh\n");

    // Git ignores the bit on disk here, so the file keeps the one that it has in the index.
    git("config", "core.fileMode", "false");
    expect(await hash("run.sh")).toBe(read);
    git("update-index", "--chmod=+x", "run.sh");
    expect(await hash("run.sh")).toBe(`${read}+x`);
    git("config", "core.fileMode", "true");

    await stage(await hash("run.sh"));
    const [staged] = await GitUtils.getStatus(dir);
    expect(staged?.headHash).not.toEndWith("+x");
    expect((await GitUtils.getFileAtRef(dir, "INDEX", "run.sh")).hash).toBe(
      String(staged?.indexHash)
    );
    expect(staged?.indexHash).toEndWith("+x");
  }, 15000);

  test("an untracked repository inside the checkout can be read and staged", async () => {
    commit({ "a.txt": "1\n" });
    write("a.txt", "2\n");
    git("init", "-q", "nested");
    git("-C", "nested", "commit", "--allow-empty", "-qm", "inside");
    const head = git("-C", "nested", "rev-parse", "HEAD").trim();
    const status = await GitUtils.getStatus(dir, ["nested"]);
    expect(status).toMatchObject([{ path: "a.txt" }, { path: "nested", workTreeHash: head }]);
    const { content, hash } = await GitUtils.getFileAtRef(dir, "WORKING_TREE", "nested");
    expect(content).toBe(`Subproject commit ${head}\n`);
    const paths = status.map((entry) => entry.path);
    await GitUtils.stageFiles(dir, paths, { nested: hash });
    expect(git("status", "--porcelain")).toBe("M  a.txt\nA  nested\n");
  });

  test("a new commit in a submodule moves its stamp", async () => {
    git("init", "-q", "nested");
    const stamp = async () => {
      git("-C", "nested", "commit", "--allow-empty", "-qm", "next");
      return (await GitUtils.getStatus(dir))[0]?.stamp;
    };
    const before = await stamp();
    expect(before).toBeDefined();
    expect(await stamp()).not.toBe(before);
  });

  test("a folder can have another letter case or Unicode form on disk than in Git", async () => {
    commit({ "Src/a.txt": "1\n" });
    fs.renameSync(at("Src"), at("moved"));
    fs.renameSync(at("moved"), at("src"));
    write("src/a.txt", "2\n");
    write("cafe\u0301/b.txt", "3\n");
    const paths = (await GitUtils.getStatus(dir)).map((entry) => entry.path);
    for (const entry of await GitUtils.getStatus(dir, paths)) {
      // Where the file system tells these names apart, Git lists a deletion.
      if (entry.workTreeStatus === "D") expect(entry.workTreeHash).toBeNull();
      else expect(entry.workTreeHash).toBe(await hash(entry.path));
    }
  });
});

describe("validateGitRef", () => {
  test("should accept valid commit hashes", () => {
    expect(() => validateGitRef("abc123")).not.toThrow();
    expect(() => validateGitRef("HEAD")).not.toThrow();
    expect(() => validateGitRef("main")).not.toThrow();
    expect(() => validateGitRef("propuesta/añadir-日本語")).not.toThrow();
    expect(() => validateGitRef("feature/my-branch")).not.toThrow();
    expect(() => validateGitRef("HEAD~3")).not.toThrow();
    expect(() => validateGitRef("HEAD^2")).not.toThrow();
    expect(() => validateGitRef("v1.0.0")).not.toThrow();
    expect(() => validateGitRef("refs/heads/main")).not.toThrow();
    expect(() => validateGitRef("stash@{0}")).not.toThrow();
  });

  test("should reject shell metacharacters", () => {
    expect(() => validateGitRef("$(whoami)")).toThrow("disallowed characters");
    expect(() => validateGitRef("`id`")).toThrow("disallowed characters");
    expect(() => validateGitRef("main; rm -rf /")).toThrow("disallowed characters");
    expect(() => validateGitRef("main && echo pwned")).toThrow("disallowed characters");
    expect(() => validateGitRef("main | cat /etc/passwd")).toThrow("disallowed characters");
    expect(() => validateGitRef("main\necho")).toThrow("disallowed characters");
  });

  test("should reject empty ref", () => {
    expect(() => validateGitRef("")).toThrow("empty or too long");
  });

  test("should reject excessively long refs", () => {
    expect(() => validateGitRef("a".repeat(257))).toThrow("empty or too long");
  });
});

describe("validateFilePath", () => {
  test("should accept valid relative paths", () => {
    expect(() => validateFilePath("src/main.ts")).not.toThrow();
    expect(() => validateFilePath("README.md")).not.toThrow();
    expect(() => validateFilePath("packages/core/src/types.ts")).not.toThrow();
  });

  test("should reject path traversal", () => {
    expect(() => validateFilePath("../../../etc/passwd")).toThrow("path traversal");
    expect(() => validateFilePath("src/../../secret")).toThrow("path traversal");
  });

  test("should reject absolute paths", () => {
    expect(() => validateFilePath("/etc/passwd")).toThrow("absolute paths");
  });

  test("should reject empty paths", () => {
    expect(() => validateFilePath("")).toThrow("empty");
  });

  test("should reject excessively long paths", () => {
    expect(() => validateFilePath("a".repeat(1025))).toThrow("too long");
  });
});
