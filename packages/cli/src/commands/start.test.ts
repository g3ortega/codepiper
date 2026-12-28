import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { parseStartOptions, runStartCommand, startSession } from "./start";

const originalFetch = globalThis.fetch;

describe("start command", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });
  describe("parseStartOptions", () => {
    test("parses basic options with required flags", () => {
      const args = ["--provider", "claude-code", "--dir", "/path/to/repo"];
      const options = parseStartOptions(args);

      expect(options.provider).toBe("claude-code");
      expect(options.dir).toBe("/path/to/repo");
    });

    test("uses current directory as default", () => {
      const args = ["--provider", "claude-code"];
      const options = parseStartOptions(args);

      expect(options.provider).toBe("claude-code");
      expect(options.dir).toBe(process.cwd());
    });

    test("parses provider aliases", () => {
      const args1 = ["--provider", "claude"];
      expect(parseStartOptions(args1).provider).toBe("claude-code");

      const args2 = ["-p", "claude-code"];
      expect(parseStartOptions(args2).provider).toBe("claude-code");

      const args3 = ["--provider", "codex"];
      expect(parseStartOptions(args3).provider).toBe("codex");
    });

    test("parses a new OpenCode terminal in the selected working directory", () => {
      const options = parseStartOptions(["-p", "opencode", "-d", "/tmp/new project"]);
      expect(options).toEqual({
        provider: "opencode",
        dir: "/tmp/new project",
        socket: "/tmp/codepiper.sock",
      });
    });

    test("rejects OpenCode policy bypass and extra arguments before connecting", () => {
      expect(() => parseStartOptions(["-p", "opencode", "--dangerous"])).toThrow("--dangerous");
      for (const args of [["--auto"], ["run", "some text"], ["--prompt", "some text"]]) {
        expect(() => parseStartOptions(["-p", "opencode", "--", ...args])).toThrow(
          "extra arguments"
        );
      }
    });

    test("validates provider value", () => {
      const args = ["--provider", "invalid-provider"];
      expect(() => parseStartOptions(args)).toThrow("Invalid provider");
    });

    test("requires provider flag", () => {
      const args: string[] = [];
      expect(() => parseStartOptions(args)).toThrow("provider is required");
    });

    test("generates a complete isolated worktree request or checks out a named branch", () => {
      const bare = parseStartOptions(["-p", "codex", "--worktree"]).worktree;
      expect(bare?.createBranch).toBe(true);
      expect(bare?.branch).toMatch(/^codepiper\/[a-f0-9-]{12}$/);
      expect(parseStartOptions(["-p", "codex", "--worktree"]).worktree?.branch).not.toBe(
        bare?.branch
      );
      expect(
        parseStartOptions(["-p", "opencode", "--branch", "topic", "--keep-worktree"]).worktree
      ).toEqual({ branch: "topic", createBranch: false, keep: true });
      expect(
        parseStartOptions(["-p", "codex", "--base", "HEAD~1", "--create-branch", "topic"]).worktree
      ).toEqual({ branch: "topic", createBranch: true, startPoint: "HEAD~1" });
      expect(() =>
        parseStartOptions(["-p", "codex", "--base", "HEAD", "--branch", "topic"])
      ).toThrow("--base");
      expect(() =>
        parseStartOptions(["-p", "codex", "--branch", "a", "--create-branch", "b"])
      ).toThrow("one worktree");
    });

    test("rejects option typos and missing worktree arguments before starting", () => {
      for (const flags of [
        ["--worktre"],
        ["--workspace", "--worktree"],
        ["--base", ""],
        ["--dir", "--validate"],
        ["--branch", "--keep-worktree"],
      ]) {
        expect(() => parseStartOptions(["-p", "codex", ...flags])).toThrow();
      }
    });

    test("resolves a saved workspace and stops before creation when validation fails", async () => {
      const called: string[] = [];
      globalThis.fetch = mock(async (url: string, init: RequestInit) => {
        called.push(url);
        if (url.endsWith("/workspaces/w")) return Response.json({ workspace: { path: "/saved" } });
        expect(JSON.parse(String(init.body))).toEqual({
          cwd: "/saved",
          branch: "topic",
          createBranch: false,
        });
        return Response.json({ valid: false, errors: ["Already checked out"], warnings: [] });
      }) as any;
      const args = parseStartOptions([
        "-p",
        "codex",
        "--workspace",
        "w",
        "--branch",
        "topic",
        "--validate",
      ]);
      await expect(startSession(args)).rejects.toThrow("Already checked out");
      expect(called).toEqual([
        "http://localhost/workspaces/w",
        "http://localhost/sessions/validate-git",
      ]);
    });

    test("parses additional args", () => {
      const args = ["--provider", "claude-code", "--dir", "/repo", "--", "arg1", "arg2"];
      const options = parseStartOptions(args);

      expect(options.additionalArgs).toEqual(["arg1", "arg2"]);
    });

    test("parses socket path", () => {
      const args = ["--provider", "claude-code", "--socket", "/custom/path.sock"];
      const options = parseStartOptions(args);

      expect(options.socket).toBe("/custom/path.sock");
    });

    test("uses default socket path", () => {
      const args = ["--provider", "claude-code"];
      const options = parseStartOptions(args);

      expect(options.socket).toBe("/tmp/codepiper.sock");
    });

    test("parses dangerous mode flag", () => {
      const args = ["--provider", "codex", "--dangerous"];
      const options = parseStartOptions(args);

      expect(options.provider).toBe("codex");
      expect(options.dangerous).toBe(true);
    });
  });

  describe("startSession", () => {
    test("starts OpenCode without a prompt and points to its terminal controls", async () => {
      const cwd = "/tmp/demo project";
      const log = spyOn(console, "log").mockImplementation(() => {});
      globalThis.fetch = mock(async (_url: string, options: RequestInit) => {
        expect(JSON.parse(String(options.body))).toEqual({ provider: "opencode", cwd });
        return Response.json({ session: { id: "demo", provider: "opencode", cwd } });
      }) as typeof fetch;
      try {
        await runStartCommand(["-p", "opencode", "-d", cwd]);
        const output = log.mock.calls.flat().join("\n");
        expect(output).toContain("codepiper attach demo");
        expect(output).toContain("/models");
        expect(output).toContain("/sessions");
        expect(output).not.toContain("codepiper logs");
      } finally {
        log.mockRestore();
      }
    });

    test("sends POST request to daemon with correct payload", async () => {
      const mockFetch = mock(async (url: string, options: any) => {
        expect(url).toBe("http://localhost/sessions");
        expect(options.unix).toBe("/tmp/codepiper.sock");
        expect(options.method).toBe("POST");

        const body = JSON.parse(options.body);
        expect(body.provider).toBe("claude-code");
        expect(body.cwd).toBe("/path/to/repo");

        return new Response(
          JSON.stringify({
            session: {
              id: "test-session-id",
              provider: "claude-code",
              cwd: "/path/to/repo",
              status: "STARTING",
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          }),
          { status: 201 }
        );
      });

      global.fetch = mockFetch as any;

      const result = await startSession({
        provider: "claude-code",
        dir: "/path/to/repo",
        socket: "/tmp/codepiper.sock",
      });

      expect(mockFetch).toHaveBeenCalled();
      expect(result.id).toBe("test-session-id");
      expect(result.status).toBe("STARTING");
    });

    test("includes additional args in request", async () => {
      const mockFetch = mock(async (url: string, options: any) => {
        const body = JSON.parse(options.body);
        expect(body.args).toEqual(["--verbose", "--debug"]);

        return new Response(
          JSON.stringify({
            session: {
              id: "test-id",
              provider: "claude-code",
              cwd: "/repo",
              status: "STARTING",
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          }),
          { status: 201 }
        );
      });

      global.fetch = mockFetch as any;

      await startSession({
        provider: "claude-code",
        dir: "/repo",
        socket: "/tmp/codepiper.sock",
        additionalArgs: ["--verbose", "--debug"],
      });

      expect(mockFetch).toHaveBeenCalled();
    });

    test("includes dangerous mode in request payload", async () => {
      const mockFetch = mock(async (_url: string, options: any) => {
        const body = JSON.parse(options.body);
        expect(body.dangerousMode).toBe(true);
        expect(body.provider).toBe("codex");

        return new Response(
          JSON.stringify({
            session: {
              id: "codex-session",
              provider: "codex",
              cwd: "/repo",
              status: "STARTING",
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          }),
          { status: 201 }
        );
      });

      global.fetch = mockFetch as any;

      await startSession({
        provider: "codex",
        dir: "/repo",
        socket: "/tmp/codepiper.sock",
        dangerous: true,
      });

      expect(mockFetch).toHaveBeenCalled();
    });

    test("handles daemon connection error", async () => {
      const mockFetch = mock(async () => {
        throw new Error("ENOENT: no such file or directory");
      });

      global.fetch = mockFetch as any;

      await expect(
        startSession({
          provider: "claude-code",
          dir: "/repo",
          socket: "/tmp/codepiper.sock",
        })
      ).rejects.toThrow("Failed to connect to daemon");
    });

    test("handles daemon error response", async () => {
      const mockFetch = mock(async () => {
        return new Response(
          JSON.stringify({
            error: "Provider not found",
          }),
          { status: 400 }
        );
      });

      global.fetch = mockFetch as any;

      await expect(
        startSession({
          provider: "claude-code",
          dir: "/repo",
          socket: "/tmp/codepiper.sock",
        })
      ).rejects.toThrow("Provider not found");
    });

    test("handles invalid JSON response", async () => {
      const mockFetch = mock(async () => {
        return new Response("not json", { status: 201 });
      });

      global.fetch = mockFetch as any;

      await expect(
        startSession({
          provider: "claude-code",
          dir: "/repo",
          socket: "/tmp/codepiper.sock",
        })
      ).rejects.toThrow();
    });
  });
});
