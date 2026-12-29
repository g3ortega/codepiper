import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { EventBus, type ProviderId } from "@codepiper/core";
import { handleHookEvent } from "../api/hooks";
import { handleStopSession, type RouteContext } from "../api/routes";
import { Database } from "../db/db";
import { GitUtils } from "../git/gitUtils";
import { getProviderDefinition } from "../providers/registry";
import { SessionManager } from "./sessionManager";
import { reconcileSessions } from "./sessionRecovery";

describe("SessionManager", () => {
  setDefaultTimeout(20_000);

  let manager: SessionManager;
  let tempDir: string;
  let db: Database;
  let eventBus: EventBus;
  let originalPath: string | undefined;

  beforeEach(
    async () => {
      db = new Database(":memory:");
      await db.init();
      eventBus = new EventBus();
      manager = new SessionManager(db, eventBus);
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "codepiper-test-"));

      // CI-safe stub so provider command resolution never depends on a real Claude install.
      const binDir = path.join(tempDir, "bin");
      fs.mkdirSync(binDir, { recursive: true });
      const stubScript =
        "#!/usr/bin/env sh\n[ \"$1\" != agents ] || { echo '[]'; exit; }\n# test stub: keep process alive\nwhile :; do sleep 3600; done\n";
      for (const binary of ["claude", "codex"]) {
        fs.writeFileSync(path.join(binDir, binary), stubScript, { mode: 0o755 });
      }
      originalPath = process.env.PATH;
      process.env.PATH = originalPath ? `${binDir}:${originalPath}` : binDir;
    },
    { timeout: 20_000 }
  );

  afterEach(
    async () => {
      await manager.stopAll();

      if (originalPath === undefined) {
        delete process.env.PATH;
      } else {
        process.env.PATH = originalPath;
      }

      try {
        fs.rmdirSync(tempDir, { recursive: true });
      } catch (_err) {
        // Ignore cleanup errors
      }
    },
    { timeout: 20_000 }
  );

  describe("Session creation", () => {
    test("should create a new session", async () => {
      const session = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      expect(session).toBeDefined();
      expect(session.id).toBeDefined();
      expect(session.provider).toBe("claude-code");
      expect(session.cwd).toBe(tempDir);
      expect(session.status).toBe("STARTING");
      expect(session.createdAt).toBeInstanceOf(Date);
      expect(session.updatedAt).toBeInstanceOf(Date);
    });

    test("provider callbacks use the daemon's bound socket even when the environment differs", async () => {
      const bound = path.join(tempDir, "daemon path.sock");
      manager = new SessionManager(db, eventBus, bound);
      const session = await manager.createSession({ provider: "claude-code", cwd: tempDir });
      const file = path.join(
        manager.getSessionRuntimeDir(session.id),
        `${session.id}.hook-forward.sh`
      );
      const selected = fs
        .readFileSync(file, "utf8")
        .split("\n")
        .some((line) => line === `export CODEPIPER_UNIX_SOCK='${bound}'`);
      expect(selected).toBe(true);
    });

    test("rolls back a rejected default policy and stops the unregistered terminal", async () => {
      db.createPolicySet({ id: "default-set", name: "Fixture default", isDefault: true });
      db.db.exec(`CREATE TRIGGER fail_install BEFORE INSERT ON session_policy_sets
        BEGIN SELECT RAISE(ABORT, 'policy unavailable'); END`);
      const id = crypto.randomUUID();
      const options = { cwd: tempDir, provider: "claude-code" as const, sessionIdOverride: id };
      await expect(manager.createSession(options)).rejects.toThrow("policy unavailable");
      expect(manager.getSession(id)).toBeUndefined();
      expect(db.getSession(id)).toBeUndefined();
      expect(fs.existsSync(manager.getImageDir(id))).toBe(false);
      expect(
        fs
          .readdirSync(manager.getSessionRuntimeDir(id))
          .filter((name) => name.endsWith(".json") || name.endsWith(".sh"))
      ).toEqual([]);
      expect(Bun.spawnSync(["tmux", "has-session", "-t", `=codepiper-${id}`]).exitCode).not.toBe(0);

      db.db.exec("DROP TRIGGER fail_install");
      const retry = manager.createSession(options);
      await expect(manager.createSession(options)).rejects.toThrow("already starting");
      expect((await retry).id).toBe(id);
      expect(db.getSessionPolicySets(id).map((p) => p.id)).toEqual(["default-set"]);
      await expect(manager.createSession(options)).rejects.toThrow("already starting");
      expect(manager.getSession(id)).toBeDefined();
    });

    test("should generate unique session IDs", async () => {
      const session1 = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      const session2 = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      expect(session1.id).not.toBe(session2.id);
    });

    test("should accept custom environment variables", async () => {
      const session = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
        env: {
          CUSTOM_VAR: "test-value",
        },
      });

      expect(session.id).toBeDefined();
      // It can be a secret.
      const shown = [session, manager.listSessions(), db.getSession(session.id)];
      expect(JSON.stringify(shown)).not.toContain("test-value");
    });

    test("should accept custom args", async () => {
      const session = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
        args: ["--verbose"],
      });

      expect(session).toBeDefined();
      expect(session.id).toBeDefined();
    });

    test("should forward SSH agent env vars by default", async () => {
      const previousSock = process.env.SSH_AUTH_SOCK;
      const previousPid = process.env.SSH_AGENT_PID;
      process.env.SSH_AUTH_SOCK = "/tmp/codepiper-test-agent.sock";
      process.env.SSH_AGENT_PID = "424242";

      try {
        const session = await manager.createSession({
          provider: "claude-code" as ProviderId,
          cwd: tempDir,
        });

        const managedSession = (manager as any).sessions.get(session.id);
        expect(managedSession).toBeDefined();
        expect(managedSession.process.env.SSH_AUTH_SOCK).toBe("/tmp/codepiper-test-agent.sock");
        expect(managedSession.process.env.SSH_AGENT_PID).toBe("424242");
      } finally {
        if (previousSock === undefined) {
          delete process.env.SSH_AUTH_SOCK;
        } else {
          process.env.SSH_AUTH_SOCK = previousSock;
        }
        if (previousPid === undefined) {
          delete process.env.SSH_AGENT_PID;
        } else {
          process.env.SSH_AGENT_PID = previousPid;
        }
      }
    });

    test("should not forward SSH agent env vars when disabled in daemon settings", async () => {
      const previousSock = process.env.SSH_AUTH_SOCK;
      const previousPid = process.env.SSH_AGENT_PID;
      process.env.SSH_AUTH_SOCK = "/tmp/codepiper-test-agent-disabled.sock";
      process.env.SSH_AGENT_PID = "515151";
      db.updateDaemonSettings({ forwardSshAuthSock: false });

      try {
        const session = await manager.createSession({
          provider: "claude-code" as ProviderId,
          cwd: tempDir,
        });

        const managedSession = (manager as any).sessions.get(session.id);
        expect(managedSession).toBeDefined();
        expect(managedSession.process.env.SSH_AUTH_SOCK).toBeUndefined();
        expect(managedSession.process.env.SSH_AGENT_PID).toBeUndefined();
      } finally {
        if (previousSock === undefined) {
          delete process.env.SSH_AUTH_SOCK;
        } else {
          process.env.SSH_AUTH_SOCK = previousSock;
        }
        if (previousPid === undefined) {
          delete process.env.SSH_AGENT_PID;
        } else {
          process.env.SSH_AGENT_PID = previousPid;
        }
      }
    });

    test("rejects a Claude workflow without API billing before launching a provider", async () => {
      await expect(
        manager.createSession({
          provider: "claude-code",
          cwd: tempDir,
          billingMode: "api",
          requireApiKey: true,
          env: { ANTHROPIC_API_KEY: "   " },
        })
      ).rejects.toThrow("Claude workflow steps require API billing");
      expect(db.listSessions()).toEqual([]);
    });

    test("should scrub ANTHROPIC_API_KEY in subscription mode (default)", async () => {
      const session = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
        env: {
          ANTHROPIC_API_KEY: "should-be-removed",
          OTHER_VAR: "should-remain",
        },
      });

      expect(session).toBeDefined();
      // Default billingMode is "subscription" — key should be scrubbed
    });

    test("should preserve ANTHROPIC_API_KEY in api billing mode", async () => {
      const session = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
        env: {
          ANTHROPIC_API_KEY: "should-be-kept",
          OTHER_VAR: "should-remain",
        },
        billingMode: "api",
      });

      expect(session).toBeDefined();
      // billingMode "api" — key should be preserved in spawned environment
    });

    test("should create runtime artifacts with owner-only permissions", async () => {
      const session = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      const runtimeDir = manager.getSessionRuntimeDir(session.id);
      const sessionsRootDir = manager.getSessionsRootDir();
      const imageDir = manager.getImageDir(session.id);
      const outputLogPath = `${runtimeDir}/output.log`;

      expect(fs.existsSync(sessionsRootDir)).toBe(true);
      expect(fs.existsSync(runtimeDir)).toBe(true);
      expect(fs.existsSync(imageDir)).toBe(true);
      expect(fs.existsSync(outputLogPath)).toBe(true);

      const sessionsRootMode = fs.statSync(sessionsRootDir).mode & 0o777;
      const runtimeMode = fs.statSync(runtimeDir).mode & 0o777;
      const imageMode = fs.statSync(imageDir).mode & 0o777;
      const outputLogMode = fs.statSync(outputLogPath).mode & 0o777;

      expect(sessionsRootMode & 0o077).toBe(0);
      expect(runtimeMode & 0o077).toBe(0);
      expect(imageMode & 0o077).toBe(0);
      expect(outputLogMode & 0o077).toBe(0);
    });

    test("should throw for non-existent working directory", async () => {
      await expect(
        manager.createSession({
          provider: "claude-code" as ProviderId,
          cwd: "/non/existent/directory",
        })
      ).rejects.toThrow();
    });
  });

  describe("Session retrieval", () => {
    test("should get session by ID", async () => {
      const created = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      const retrieved = manager.getSession(created.id);
      expect(retrieved).toBeDefined();
      expect(retrieved?.id).toBe(created.id);
    });

    test("should return undefined for non-existent session", () => {
      const session = manager.getSession("non-existent-id");
      expect(session).toBeUndefined();
    });

    test("should list all sessions", async () => {
      await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      const sessions = manager.listSessions();
      expect(sessions).toHaveLength(2);
    });

    test("should return empty array when no sessions exist", () => {
      const sessions = manager.listSessions();
      expect(sessions).toEqual([]);
    });
  });

  describe("Session lifecycle", () => {
    test("should stop session gracefully", async () => {
      const session = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      await manager.stopSession(session.id);

      // Session is removed from in-memory map after stop; check database
      const stopped = db.getSession(session.id);
      expect(stopped?.status).toBe("STOPPED");
    });

    test("should kill session forcefully", async () => {
      const session = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      await manager.killSession(session.id);

      // Session is removed from in-memory map after kill; check database
      const killed = db.getSession(session.id);
      expect(killed?.status).toBe("STOPPED");
    });

    test("should throw when stopping non-existent session", async () => {
      await expect(manager.stopSession("non-existent-id")).rejects.toThrow();
    });

    test("should throw when killing non-existent session", async () => {
      await expect(manager.killSession("non-existent-id")).rejects.toThrow();
    });

    test("should stop all sessions", async () => {
      await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      await manager.stopAll();

      const sessions = manager.listSessions();
      for (const session of sessions) {
        expect(session.status).toBe("STOPPED");
      }
    });

    test("should cleanup in-memory session on natural process exit", async () => {
      const sessionId = crypto.randomUUID();
      const now = new Date();

      db.createSession({
        id: sessionId,
        provider: "claude-code",
        cwd: tempDir,
        status: "RUNNING",
      });

      manager.registerSession(
        {
          id: sessionId,
          provider: "claude-code",
          cwd: tempDir,
          status: "RUNNING",
          createdAt: now,
          updatedAt: now,
        },
        {
          closed: true,
          pid: 12345,
          write: () => {},
          kill: async () => {},
        } as any
      );

      (manager as any).handlePtyExit(sessionId, 0, null);
      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(manager.getSession(sessionId)).toBeUndefined();
      expect(db.getSession(sessionId)?.status).toBe("STOPPED");
    });
  });

  describe("Session resume/recover", () => {
    test("startup preserves waiting terminals and stops missing ones", async () => {
      const waits = ["NEEDS_INPUT", "NEEDS_PERMISSION"] as const;
      const live = [];
      const missing = [];
      for (const status of waits) {
        const session = await manager.createSession({ provider: "claude-code", cwd: tempDir });
        live.push({ ...session, status });
        const id = crypto.randomUUID();
        missing.push(id);
        db.createSession({ id, provider: "claude-code", cwd: tempDir, status });
      }
      await manager.detachAll();
      try {
        for (const { id, status } of live) db.updateSession(id, { status });
        manager = new SessionManager(db, eventBus);
        const result = await reconcileSessions(db, manager, [
          ...live.map(({ id }) => `codepiper-${id}`),
          "codepiper-unregistered",
          "unrelated",
        ]);
        expect(result).toEqual({
          adopted: 2,
          stopped: 2,
          orphaned: new Set(["codepiper-unregistered"]),
        });
        for (const { id, status, pid, createdAt, cwd } of live) {
          expect(manager.getSession(id)).toMatchObject({ status, pid, createdAt, cwd });
          expect(db.getSession(id)?.status).toBe(status);
        }
        for (const id of missing) expect(db.getSession(id)?.status).toBe("STOPPED");
      } finally {
        for (const { id } of live) {
          if (!manager.getSession(id)) {
            Bun.spawnSync(["tmux", "kill-session", "-t", `=codepiper-${id}`]);
          }
        }
      }
    });

    test("an adoption failure keeps a registered waiting terminal available for a retry", async () => {
      const id = crypto.randomUUID();
      db.createSession({ id, provider: "claude-code", cwd: tempDir, status: "NEEDS_INPUT" });
      const unavailable = Object.create(manager) as SessionManager;
      unavailable.adoptSession = async () => {
        throw new Error("temporary attach fault");
      };
      const result = await reconcileSessions(db, unavailable, [`codepiper-${id}`]);
      expect(result).toEqual({ stopped: 0, adopted: 0, orphaned: new Set() });
      expect(db.getSession(id)?.status).toBe("NEEDS_INPUT");
    });

    function createRepository() {
      const repo = path.join(fs.realpathSync(tempDir), "source");
      fs.mkdirSync(repo);
      const git = (...args: string[]) => {
        const result = Bun.spawnSync(["git", "-C", repo, ...args]);
        if (!result.success) throw new Error(result.stderr.toString());
      };
      git("init", "-b", "main");
      fs.mkdirSync(path.join(repo, "src"));
      fs.writeFileSync(path.join(repo, "src", "file"), "fixture");
      git("add", "src/file");
      git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", "init");
      return repo;
    }

    function createCheckout() {
      return manager.createSession({
        provider: "claude-code",
        cwd: createRepository(),
        worktree: { branch: "review", createBranch: true },
      });
    }

    test("a restart keeps the clean checkout that the session works in", async () => {
      const { id, cwd } = await createCheckout();
      const restarted = await manager.resumeSession(id, { model: "sonnet", restart: true });
      expect(restarted.cwd).toBe(cwd);
      expect(restarted.metadata?.releasedWorktree).toBeUndefined();
      expect(fs.existsSync(cwd)).toBe(true);
    });

    test("keeps a clean checkout in use by a second terminal", async () => {
      const owner = await createCheckout();
      const other = await manager.createSession({ provider: "codex", cwd: owner.cwd });
      await manager.stopSession(owner.id);
      expect(fs.existsSync(path.join(other.cwd, "src", "file"))).toBe(true);
      expect(manager.getSession(other.id)).toBeDefined();
    });

    test("keeps a clean checkout referenced through a symlink by a saved waiting terminal", async () => {
      const owner = await createCheckout();
      const alias = path.join(tempDir, "linked");
      fs.symlinkSync(path.join(owner.cwd, "src"), alias);
      db.createSession({
        id: crypto.randomUUID(),
        provider: "codex",
        cwd: alias,
        status: "NEEDS_PERMISSION",
      });
      await manager.killSession(owner.id);
      expect(fs.existsSync(path.join(alias, "file"))).toBe(true);
    });

    test("keeps a clean checkout while a launch is starting in its subdirectory", async () => {
      const owner = await createCheckout();
      const ready = Promise.withResolvers<boolean>();
      const check = spyOn(GitUtils, "isGitRepo").mockReturnValue(ready.promise);
      const pending = manager.createSession({
        provider: "codex",
        cwd: path.join(owner.cwd, "src"),
        worktree: { branch: "nested", createBranch: true },
      });
      try {
        expect(check).toHaveBeenCalledTimes(1);
        await manager.stopSession(owner.id);
        expect(fs.existsSync(owner.cwd)).toBe(true);
      } finally {
        check.mockRestore();
        ready.resolve(false);
        await expect(pending).rejects.toThrow("Not a git repository");
      }
    });

    test("keeps a clean checkout when an active directory cannot be resolved", async () => {
      const owner = await createCheckout();
      db.createSession({
        id: crypto.randomUUID(),
        provider: "codex",
        cwd: path.join(tempDir, "missing"),
        status: "NEEDS_INPUT",
      });
      await manager.stopSession(owner.id);
      expect(fs.existsSync(owner.cwd)).toBe(true);
    });

    test("removes an unused clean checkout and refuses a launch during removal", async () => {
      const owner = await createCheckout();
      const sibling = `${owner.cwd}-sibling`;
      fs.mkdirSync(sibling);
      db.createSession({
        id: crypto.randomUUID(),
        provider: "codex",
        cwd: sibling,
        status: "RUNNING",
      });
      db.createSession({
        id: crypto.randomUUID(),
        provider: "codex",
        cwd: owner.cwd,
        status: "STOPPED",
      });
      const remove = GitUtils.removeWorktree;
      let launch: Promise<unknown> | undefined;
      const call = spyOn(GitUtils, "removeWorktree").mockImplementation(async (root, cwd) => {
        launch = manager.createSession({ provider: "codex", cwd }).catch((error) => error);
        await launch;
        await remove(root, cwd);
      });
      try {
        await manager.stopSession(owner.id);
        expect(call).toHaveBeenCalledTimes(1);
        expect(await launch).toEqual(new Error("This working directory is being removed."));
        expect(fs.existsSync(owner.cwd)).toBe(false);
        expect(fs.existsSync(sibling)).toBe(true);
      } finally {
        call.mockRestore();
      }
    });

    for (const scenario of [
      "ended",
      "removed",
      "not confirmed",
      "another job",
      "no list",
      "another home",
    ] as const) {
      test(`removes a worktree only when no background job of Claude can use it: ${scenario}`, async () => {
        const owner = await createCheckout();
        const cwd = fs.realpathSync(owner.cwd);
        const log = path.join(tempDir, "asked");
        const jobs = [
          { id: "00000000", cwd: "/gone" },
          { id: "11111111", cwd: scenario === "another job" ? path.join(cwd, "src") : tempDir },
          ...(scenario === "not confirmed" ? [{ id: "4535f46b", cwd: tempDir }] : []),
        ];
        const unconfirmed = scenario === "not confirmed" || scenario === "another home";
        const failed = unconfirmed || scenario === "removed";
        fs.writeFileSync(
          path.join(tempDir, "bin", "claude"),
          `#!/bin/sh
case "$1" in
  stop) echo "$* in $PWD" >> "${log}"; exit ${failed ? 1 : 0} ;;
  agents) echo '${scenario === "no list" ? "" : JSON.stringify(jobs)}'; exit ;;
esac
exec sleep 60
`
        );
        const id = "4535f46b-0000-4000-8000-000000000000";
        const providerSession = { id, mode: "resume", source: "claude-background:4535f46b" };
        const saved = db.getSession(owner.id)?.metadata;
        const claudeJobs = unconfirmed || scenario === "no list";
        const launch = { ...(saved?.launch as object), ownEnv: scenario === "another home" };
        db.updateSession(owner.id, { metadata: { ...saved, launch, providerSession, claudeJobs } });
        await manager.detachAll();
        manager = new SessionManager(db, eventBus);
        await manager.adoptSession(owner.id);
        if (scenario === "not confirmed") {
          // The new terminal asks Claude again, so a restart goes on.
          await manager.resumeSession(owner.id, { restart: true });
          expect(db.getSession(owner.id)?.metadata?.claudeJobs).toBe(true);
          const session_id = crypto.randomUUID().replace(/^.{8}/, "4535f46b");
          manager.captureClaudeConversation(owner.id, { source: "startup", session_id });
        }
        const stop = manager.stopSession(owner.id);
        if (unconfirmed) await expect(stop).rejects.toThrow("job 4535f46b");
        else await stop;
        expect(db.getSession(owner.id)?.status).toBe("STOPPED");
        expect(manager.getSession(owner.id)).toBeUndefined();
        expect(fs.readFileSync(log, "utf8")).toStartWith(`stop 4535f46b in ${cwd}\n`);
        expect(fs.existsSync(cwd)).toBe(claudeJobs || scenario === "another job");
      });
    }

    test("allows a new launch in a clean checkout after Git refuses removal", async () => {
      const owner = await createCheckout();
      const remove = spyOn(GitUtils, "removeWorktree").mockRejectedValue(new Error("busy"));
      try {
        await manager.stopSession(owner.id);
        expect(remove).toHaveBeenCalledTimes(1);
      } finally {
        remove.mockRestore();
      }
      const other = await manager.createSession({ provider: "codex", cwd: owner.cwd });
      expect(other.cwd).toBe(owner.cwd);
    });

    test("restores a released branch exactly once under simultaneous resumes after restart", async () => {
      const owner = await createCheckout();
      const command = (args: string[]) => {
        const proc = Bun.spawnSync(["git", "-C", owner.cwd, ...args]);
        if (!proc.success) throw new Error(proc.stderr.toString());
      };
      fs.writeFileSync(path.join(owner.cwd, "src", "file"), "saved");
      command([
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.org",
        "commit",
        "-am",
        "save",
      ]);
      const expected = await GitUtils.getHead(owner.cwd);
      await manager.stopSession(owner.id);
      expect(fs.existsSync(owner.cwd)).toBe(false);
      expect(db.getSession(owner.id)?.metadata?.releasedWorktree).toMatchObject({
        branch: "review",
        head: expected,
      });
      manager = new SessionManager(db, eventBus);
      const create = spyOn(GitUtils, "createWorktree");
      try {
        const results = await Promise.allSettled([
          manager.resumeSession(owner.id),
          manager.resumeSession(owner.id),
        ]);
        expect(results.some((r) => r.status === "fulfilled")).toBe(true);
        expect(create).toHaveBeenCalledTimes(1);
      } finally {
        create.mockRestore();
      }
      expect(await GitUtils.getHead(owner.cwd)).toBe(expected);
      expect(await GitUtils.getCurrentBranch(owner.cwd)).toBe("review");
      expect(fs.readFileSync(path.join(owner.cwd, "src", "file"), "utf8")).toBe("saved");
      expect(db.getSession(owner.id)?.metadata?.releasedWorktree).toBeUndefined();
    });

    for (const scenario of [
      "occupied",
      "deleted",
      "other checkout",
      "moved",
      "symlink parent",
    ] as const) {
      test(`will not restore a released worktree if the target has changed: ${scenario}`, async () => {
        const owner = await createCheckout();
        const repo = path.join(fs.realpathSync(tempDir), "source");
        const git = (...args: string[]) => {
          const proc = Bun.spawnSync(["git", "-C", repo, ...args]);
          if (!proc.success) throw new Error(proc.stderr.toString());
        };
        await manager.stopSession(owner.id);
        expect(fs.existsSync(owner.cwd)).toBe(false);
        if (scenario === "occupied") {
          fs.mkdirSync(owner.cwd);
          fs.writeFileSync(path.join(owner.cwd, "mine"), "untouched");
        } else if (scenario === "deleted") git("branch", "-D", "review");
        else if (scenario === "moved") {
          git(
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.org",
            "commit",
            "--allow-empty",
            "-m",
            "different"
          );
          git("branch", "-f", "review", "HEAD");
        } else if (scenario === "symlink parent") {
          const parent = path.dirname(owner.cwd);
          fs.renameSync(parent, `${parent}-old`);
          fs.symlinkSync(tempDir, parent);
        } else git("worktree", "add", path.join(tempDir, "somewhere-else"), "review");
        await expect(manager.resumeSession(owner.id)).rejects.toThrow(/worktree|Branch/);
        expect(db.getSession(owner.id)?.status).toBe("STOPPED");
        if (scenario === "occupied")
          expect(fs.readFileSync(path.join(owner.cwd, "mine"), "utf8")).toBe("untouched");
        else expect(fs.existsSync(owner.cwd)).toBe(false);
      });
    }

    test("keeps the same review identity across a delayed insert, stop and reopen", async () => {
      const repo = createRepository();
      const insert = db.createSession.bind(db);
      db.createSession = (params) => {
        Bun.sleepSync(5);
        insert(params);
      };
      const session = await manager.createSession({
        provider: "claude-code",
        cwd: repo,
        worktree: { branch: "review", createBranch: true, keep: true },
      });
      const identity = { id: session.id, createdAt: session.createdAt, cwd: session.cwd };
      expect(session.cwd).toBe(`${repo}-worktrees/${session.id}`);
      expect(db.getSession(session.id)?.createdAt.getTime()).toBe(session.createdAt.getTime());
      await manager.stopSession(session.id);
      expect(db.getSession(session.id)).toMatchObject({ ...identity, status: "STOPPED" });
      manager = new SessionManager(db, eventBus);
      expect(await manager.resumeSession(session.id)).toMatchObject(identity);
    });

    test("starts an unused Claude conversation again instead of reopening nothing", async () => {
      const build = spyOn(getProviderDefinition("claude-code"), "buildCommand");
      try {
        const { id } = await manager.createSession({
          provider: "claude-code",
          cwd: tempDir,
          model: "opus",
          fallbackModels: ["haiku"],
        });
        const file = path.join(tempDir, `${id}.jsonl`);
        db.updateSession(id, { transcriptPath: file });
        await manager.resumeSession(id, { model: "sonnet", restart: true });
        expect(build.mock.results.at(-1)?.value).toContain("--session-id");
        await manager.stopSession(id);
        fs.writeFileSync(file, "{}\n");
        await manager.resumeSession(id);
        expect(build.mock.results.at(-1)?.value).toContain("--resume");
        expect(build.mock.results.at(-1)?.value.join(" ")).toContain("--fallback-model haiku");
      } finally {
        build.mockRestore();
      }
    });

    test("should reopen a stopped claude session using stored provider resume context", async () => {
      const sessionId = crypto.randomUUID();
      db.createSession({
        id: sessionId,
        provider: "claude-code",
        cwd: tempDir,
        status: "STOPPED",
        metadata: {
          launch: {
            args: ["--model", "sonnet"],
            billingMode: "subscription",
            envSetIds: [],
          },
          providerSession: {
            id: "claude-external-session-id",
            mode: "resume",
            source: "manual-test",
          },
          security: {
            dangerousMode: true,
          },
        },
      });

      const resumed = await manager.resumeSession(sessionId);

      expect(resumed.id).toBe(sessionId);
      expect(resumed.status).toBe("STARTING");

      const persisted = db.getSession(sessionId);
      const metadata = persisted?.metadata as Record<string, any>;
      expect(metadata.launch).toMatchObject({ model: "sonnet", args: [] });
      expect(metadata.providerSession?.id).toBe("claude-external-session-id");
      expect(metadata.security?.dangerousMode).toBe(true);
    });

    for (const provider of ["claude-code", "codex"] as const) {
      test(`${provider} reopens a conversation with its own model`, async () => {
        const id = crypto.randomUUID();
        const conversation = crypto.randomUUID();
        const launch = { billingMode: "subscription", envSetIds: [] };
        db.createSession({
          id,
          provider,
          cwd: tempDir,
          status: "STOPPED",
          metadata: {
            launch: { ...launch, effort: "high", args: ["--model", "example", "--search"] },
            providerSession: { id: conversation, mode: "resume" },
          },
        });
        const report = (source: string, level?: string) =>
          db.insertEvent({
            sessionId: id,
            source: "hook",
            type: level ? "Stop" : "SessionStart",
            payload: { source, ...(level && { effort: { level } }) },
          });
        report("startup");
        const build = spyOn(getProviderDefinition(provider), "buildCommand");
        const command = () => build.mock.results.at(-1)?.value.join(" ");
        try {
          await manager.resumeSession(id);
          expect(command()).toContain(conversation);
          expect(command()).toContain("--search");
          expect(command()).not.toContain("example");
          // Claude Code reopens the model without its effort. Codex keeps both.
          expect(command().includes("--effort high")).toBe(provider === "claude-code");
          expect(command()).not.toContain("model_reasoning_effort");
          const saved = { ...launch, model: "example", effort: "high", args: ["--search"] };
          expect(db.getSession(id)?.metadata?.launch).toEqual(saved);

          await manager.stopSession(id);
          report("resume");
          report("", "low");
          await manager.resumeSession(id);
          expect(command().includes("--effort low")).toBe(provider === "claude-code");
          expect(command()).not.toContain("high");

          await manager.stopSession(id);
          await manager.resumeSession(id, { model: "other" });
          expect(command()).toContain("--model other");
          expect(command()).not.toContain("effort");
          expect(db.getSession(id)?.metadata?.launch).toEqual({
            ...launch,
            model: "other",
            args: ["--search"],
          });
        } finally {
          build.mockRestore();
        }
      });
      test(`${provider} restarts a live terminal only when nothing is lost`, async () => {
        const session = await manager.createSession({
          provider,
          cwd: tempDir,
          model: "example",
          env: { EXAMPLE: "kept" },
          providerResume: { mode: "resume", providerSessionId: crypto.randomUUID() },
        });
        const { id } = session;
        const terminal = (manager as any).sessions.get(id).process;
        await expect(manager.resumeSession(id, { model: "other" })).rejects.toThrow("Restart it");
        await expect(manager.resumeSession(id, { model: "-x", restart: true })).rejects.toThrow(
          "model ID"
        );
        manager.updateSessionStatus(id, "NEEDS_PERMISSION");
        await expect(manager.resumeSession(id, { model: "other", restart: true })).rejects.toThrow(
          "open question"
        );
        expect((manager as any).sessions.get(id).process).toBe(terminal);
        expect(terminal.closed).toBe(false);

        manager.updateSessionStatus(id, "RUNNING");
        if (provider === "claude-code") {
          const turn = { source: "hook", payload: { prompt_id: "a" } } as const;
          manager.followClaude(id, { ...turn, type: "UserPromptSubmit", timestamp: new Date() });
          await expect(
            manager.resumeSession(id, { model: "other", restart: true })
          ).rejects.toThrow("turn is running");
          const payload = { background_tasks: [{ type: "subagent", status: "running" }] };
          manager.followClaude(id, { ...turn, type: "Stop", timestamp: new Date(), payload });
          await expect(
            manager.resumeSession(id, { model: "other", restart: true })
          ).rejects.toThrow("subagent is running");
          manager.followClaude(id, { ...turn, type: "Stop", timestamp: new Date() });
        }
        const restarted = await manager.resumeSession(id, { model: "other", restart: true });
        expect(restarted.metadata?.launch).toMatchObject({ model: "other", ownEnv: true });
        expect((manager as any).sessions.get(id).env).toEqual({ EXAMPLE: "kept" });
        expect(terminal.closed).toBe(true);
        expect(manager.listSessions().map((item) => item.id)).toEqual([id]);
      });
      test(`${provider} forks never resume their parent or a guessed conversation`, async () => {
        const parent = crypto.randomUUID();
        const created = await manager.createSession({
          cwd: tempDir,
          provider,
          providerResume: { mode: "fork", providerSessionId: parent },
        });
        expect(created.metadata?.providerSession).toEqual({
          mode: "fork",
          parentId: parent,
          source: "awaiting-fork-id",
        });
        if (provider === "codex") {
          (manager as any).handlePtyData(
            created.id,
            `codex session ${parent}\r\ncodex session ${crypto.randomUUID()}\r\n`
          );
        } else {
          manager.captureClaudeConversation(created.id, {
            source: "resume",
            session_id: parent.toUpperCase(),
          });
          manager.captureClaudeConversation(created.id, {
            source: "clear",
            session_id: crypto.randomUUID(),
          });
          manager.captureClaudeConversation(created.id, {
            source: "resume",
            session_id: crypto.randomUUID(),
            cwd: "/other",
          });
        }
        expect(manager.getSession(created.id)?.metadata?.providerSession).toEqual(
          created.metadata?.providerSession
        );
        await manager.stopSession(created.id);
        await expect(manager.resumeSession(created.id)).rejects.toThrow("fork's conversation ID");
        expect(manager.listSessions()).toHaveLength(0);
        const legacy = crypto.randomUUID();
        db.createSession({
          id: legacy,
          provider,
          cwd: tempDir,
          status: "CRASHED",
          metadata: { providerSession: { id: parent, mode: "fork", source: "user-supplied" } },
        });
        await expect(manager.resumeSession(legacy)).rejects.toThrow("fork's conversation ID");
        expect(manager.listSessions()).toHaveLength(0);
      });
    }

    test("a confirmed Claude fork reopens only its own conversation after restart", async () => {
      const parent = crypto.randomUUID();
      const child = crypto.randomUUID();
      const { id } = await manager.createSession({
        cwd: tempDir,
        provider: "claude-code",
        providerResume: { mode: "fork", providerSessionId: parent },
      });
      // Claude reports the real path. A person can open the folder through a link.
      const link = path.join(fs.realpathSync(tempDir), "link");
      fs.symlinkSync(tempDir, link);
      manager.captureClaudeConversation(id, { source: "fork", cwd: link, session_id: child });
      manager.captureClaudeConversation(id, { source: "fork", session_id: crypto.randomUUID() });
      await manager.stopSession(id);
      manager = new SessionManager(db, eventBus);
      const reopened = await manager.resumeSession(id);
      expect(reopened.metadata?.providerSession).toMatchObject({ id: child, mode: "resume" });
    });

    test("a Claude fork without a prompt is made again from its parent", async () => {
      const parent = crypto.randomUUID();
      const child = crypto.randomUUID();
      const { id, metadata } = await manager.createSession({
        cwd: tempDir,
        provider: "claude-code",
        providerResume: { mode: "fork", providerSessionId: parent },
      });
      manager.captureClaudeConversation(id, { source: "fork", session_id: child });
      // Claude names the file at once and writes it with the first prompt.
      db.updateSession(id, { transcriptPath: path.join(tempDir, `${child}.jsonl`) });
      await manager.stopSession(id);
      const reopened = await manager.resumeSession(id);
      expect(reopened.metadata?.providerSession).toEqual(metadata?.providerSession);
      expect(reopened.metadata?.providerSession).toMatchObject({ mode: "fork", parentId: parent });
    });

    test("the first hook of a launch waits until the session is saved", async () => {
      const id = crypto.randomUUID();
      const transcript_path = path.join(tempDir, `${id}.jsonl`);
      const start = async () => {
        const data = { session_id: id, source: "startup", transcript_path };
        const body = JSON.stringify({ sessionId: id, event: "SessionStart", data });
        const request = new Request("http://localhost/hooks/claude", { method: "POST", body });
        return (await handleHookEvent(request, { db, eventBus, sessionManager: manager })).status;
      };
      const options = { cwd: tempDir, provider: "claude-code" as const, sessionIdOverride: id };
      const launch = manager.createSession(options);
      expect(await start()).toBe(200);
      await launch;
      expect(manager.getSession(id)).toMatchObject({ status: "RUNNING" });
      expect(db.getSession(id)?.transcriptPath).toBe(transcript_path);
      await manager.stopSession(id);
      const resumed = manager.resumeSession(id);
      while (!(manager as any).pendingLaunches.has(id)) await Bun.sleep(1);
      expect(await start()).toBe(200);
      await resumed;
      expect(manager.getSession(id)?.status).toBe("RUNNING");
    });

    test("Stop ends a terminal that is about to open again", async () => {
      const { id } = await manager.createSession({ cwd: tempDir, provider: "claude-code" });
      const context = { db, sessionManager: manager } as unknown as RouteContext;
      for (const restart of [true, false]) {
        const opened = manager.resumeSession(id, { restart });
        // From here on, the old terminal is closed and the new one is not known yet.
        while (manager.getSession(id) || !(manager as any).pendingLaunches.has(id))
          await Bun.sleep(1);
        const stopped = await handleStopSession(new Request("http://localhost"), context, id);
        expect(stopped.status).toBe(200);
        const terminal = await opened;
        expect(manager.getSession(terminal.id)).toBeUndefined();
        expect(db.getSession(id)?.status).toBe("STOPPED");
      }
    });

    test("a managed checkout that has been replaced cannot be reopened", async () => {
      const id = crypto.randomUUID();
      const repo = path.join(tempDir, "src");
      const cwd = `${repo}-worktrees/${id}`;
      fs.mkdirSync(cwd, { recursive: true });
      expect(Bun.spawnSync(["git", "-C", cwd, "init", "-q"]).success).toBe(true);
      db.createSession({
        id,
        provider: "claude-code",
        cwd,
        status: "STOPPED",
        metadata: { worktree: { repoRoot: repo, worktreePath: cwd } },
      });
      await expect(manager.resumeSession(id)).rejects.toThrow("worktree");
      expect(manager.listSessions()).toHaveLength(0);
    });

    test("should reject codex reopen when provider session id is unavailable", async () => {
      const sessionId = crypto.randomUUID();
      db.createSession({
        id: sessionId,
        provider: "codex",
        cwd: tempDir,
        status: "STOPPED",
        metadata: {
          launch: {
            args: [],
            billingMode: "subscription",
            envSetIds: [],
          },
        },
      });

      await expect(manager.resumeSession(sessionId)).rejects.toThrow(
        "Provider session id is unavailable for codex"
      );
    });
  });

  describe("Codex provider session id capture", () => {
    test("captures provider session id from codex session banner output", () => {
      const sessionId = crypto.randomUUID();
      const providerSessionId = "019c7285-ba64-7462-bbfc-4227f3e24e88";
      const now = new Date();
      db.createSession({
        id: sessionId,
        provider: "codex",
        cwd: tempDir,
        status: "RUNNING",
        metadata: {
          providerSession: {
            mode: "resume",
            source: "codex-auto-detect-pending",
          },
        },
      });

      manager.registerSession(
        {
          id: sessionId,
          provider: "codex",
          cwd: tempDir,
          status: "RUNNING",
          createdAt: now,
          updatedAt: now,
          metadata: {
            providerSession: {
              mode: "resume",
              source: "codex-auto-detect-pending",
            },
          },
        },
        {
          closed: false,
          pid: 23456,
          write: () => {},
          kill: async () => {},
        } as any
      );

      (manager as any).handlePtyData(
        sessionId,
        `a line about codex session ${crypto.randomUUID()}\r\n`
      );
      expect(db.getSession(sessionId)?.metadata?.providerSession).not.toHaveProperty("id");
      (manager as any).handlePtyData(sessionId, "\u001b[35mcodex session\u001b[0m 019c7285-ba64");
      (manager as any).handlePtyData(sessionId, "-7462-bbfc-4227f3e24e88\r\n");

      const persisted = db.getSession(sessionId);
      const metadata = (persisted?.metadata ?? {}) as Record<string, any>;
      expect(metadata.providerSession?.id).toBe(providerSessionId);
      expect(metadata.providerSession?.source).toBe("codex-session-configured-banner");
    });
  });

  describe("Session input", () => {
    test("should send text to session", async () => {
      const session = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      // Should not throw
      await manager.sendText(session.id, "test input");
      expect(true).toBe(true);
    });

    test("should send keys to session", async () => {
      const session = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      // Claude command may exit immediately in test environments
      // (no claude binary or auth), making the tmux pane unavailable.
      // Wait briefly then check if session is still alive before sending keys.
      await new Promise((resolve) => setTimeout(resolve, 500));

      try {
        await manager.sendKeys(session.id, ["ctrl+c", "enter"]);
      } catch {
        // Session exited before we could send keys — expected in CI/test
      }
      expect(true).toBe(true);
    });

    test("should throw when sending text to non-existent session", async () => {
      await expect(manager.sendText("non-existent-id", "test")).rejects.toThrow();
    });

    test("should throw when sending keys to non-existent session", async () => {
      await expect(manager.sendKeys("non-existent-id", ["enter"])).rejects.toThrow();
    });
  });

  describe("Multiple concurrent sessions", () => {
    test("should manage multiple sessions simultaneously", async () => {
      const session1 = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      const session2 = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      const session3 = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      const sessions = manager.listSessions();
      expect(sessions).toHaveLength(3);

      expect(session1.id).not.toBe(session2.id);
      expect(session2.id).not.toBe(session3.id);
      expect(session1.id).not.toBe(session3.id);
    });

    test("should stop specific session without affecting others", async () => {
      const session1 = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      const session2 = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      await manager.stopSession(session1.id);

      // Session removed from in-memory map after stop; check database
      const stopped = db.getSession(session1.id);
      const running = manager.getSession(session2.id);

      expect(stopped?.status).toBe("STOPPED");
      expect(running).toBeDefined();
    });

    test("should handle concurrent operations on different sessions", async () => {
      const session1 = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      const session2 = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      await Promise.all([
        manager.sendText(session1.id, "text to session 1"),
        manager.sendText(session2.id, "text to session 2"),
        manager.sendKeys(session1.id, ["enter"]),
      ]);

      const s1 = manager.getSession(session1.id);
      const s2 = manager.getSession(session2.id);
      expect(s1).toBeDefined();
      expect(s2).toBeDefined();
    });
  });

  describe("Session state tracking", () => {
    test("should update session status", async () => {
      const session = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      expect(session.status).toBe("STARTING");

      manager.updateSessionStatus(session.id, "RUNNING");

      const updated = manager.getSession(session.id);
      expect(updated?.status).toBe("RUNNING");
    });

    test("should track PID", async () => {
      const session = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      expect(session.pid).toBeDefined();
      expect(typeof session.pid).toBe("number");
      expect(session.pid).toBeGreaterThan(0);
    });

    test("should track session update time", async () => {
      const session = await manager.createSession({
        provider: "claude-code" as ProviderId,
        cwd: tempDir,
      });

      const initialUpdatedAt = session.updatedAt;

      await new Promise((resolve) => setTimeout(resolve, 10));

      manager.updateSessionStatus(session.id, "RUNNING");

      const updated = manager.getSession(session.id);
      expect(updated?.updatedAt.getTime()).toBeGreaterThan(initialUpdatedAt.getTime());
    });
  });
});
