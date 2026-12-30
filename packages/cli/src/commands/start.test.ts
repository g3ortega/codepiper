import { describe, expect, spyOn, test } from "bun:test";
import { parseStartOptions, runStartCommand, startSession } from "./start";

const launchId = "cf61cfe6-cebf-4eeb-8761-1cc8f819b50f";
const socket = "/tmp/codepiper.sock";

describe("start command", () => {
  describe("parseStartOptions", () => {
    test("parses basic options with required flags", () => {
      expect(
        parseStartOptions(["--provider", "claude-code", "--dir", "/path/to/repo"])
      ).toMatchObject({ provider: "claude-code", dir: "/path/to/repo" });
    });

    test("uses current directory as default", () => {
      expect(parseStartOptions(["--provider", "claude-code"])).toMatchObject({
        provider: "claude-code",
        dir: process.cwd(),
      });
    });

    test("parses provider aliases", () => {
      expect(parseStartOptions(["--provider", "claude"]).provider).toBe("claude-code");
      expect(parseStartOptions(["-p", "claude-code"]).provider).toBe("claude-code");
      expect(parseStartOptions(["--provider", "codex"]).provider).toBe("codex");
    });

    test("parses a new OpenCode terminal in the selected working directory", () => {
      const options = parseStartOptions(["-p", "opencode", "-d", "/tmp/new project"]);
      expect(options).toEqual({
        provider: "opencode",
        dir: "/tmp/new project",
        socket: process.env.CODEPIPER_SOCKET || "/tmp/codepiper.sock",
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
      expect(() => parseStartOptions(["--provider", "invalid-provider"])).toThrow(
        "Invalid provider"
      );
    });

    test("requires provider flag", () => {
      expect(() => parseStartOptions([])).toThrow("provider is required");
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
      using request = spyOn(globalThis, "fetch").mockImplementation((async (
        url: string,
        init: RequestInit
      ) => {
        if (url.endsWith("/workspaces"))
          return Response.json({ workspaces: [{ id: "7d3f", name: "Work tree" }] });
        if (url.endsWith("/workspaces/7d3f"))
          return Response.json({ workspace: { path: "/saved" } });
        expect(JSON.parse(String(init.body))).toEqual({
          cwd: "/saved",
          branch: "topic",
          createBranch: false,
        });
        return Response.json({ valid: false, errors: ["Already checked out"], warnings: [] });
      }) as typeof fetch);
      const args = parseStartOptions([
        "-p",
        "codex",
        "--workspace",
        "work tree",
        "--branch",
        "topic",
        "--validate",
      ]);
      await expect(startSession(args)).rejects.toThrow("Already checked out");
      expect(request.mock.calls.map(([url]) => url)).toEqual([
        "http://localhost/workspaces",
        "http://localhost/workspaces/7d3f",
        "http://localhost/sessions/validate-git",
      ]);
    });

    test("accepts a single lowercase UUID v4 before the provider argument delimiter", () => {
      const prefix = ["-p", "codex"];
      const provider = ["--launch-id", "a provider argument", "--", "--launch-id=other"];
      expect(parseStartOptions([...prefix, "--", ...provider]).launchId).toBeUndefined();
      const options = parseStartOptions([...prefix, `--launch-id=${launchId}`, "--", ...provider]);
      expect(options.launchId).toBe(launchId);
      expect(options.additionalArgs).toEqual(provider);
      for (const flags of [
        ["--launch-id"],
        ["--launch-id="],
        ["--launch-id", "--validate"],
        ["--launch-id", launchId.toUpperCase()],
        ["--launch-id", launchId.replace("-4eeb-", "-7eeb-")],
        ["--launch-id", launchId, "--launch-id", launchId],
        [`--launch-id=${launchId}`, "--launch-id", crypto.randomUUID()],
      ]) {
        expect(() => parseStartOptions([...prefix, ...flags])).toThrow("--launch-id");
      }
    });

    test("parses additional args", () => {
      const args = ["--provider", "claude-code", "--dir", "/repo", "--", "arg1", "arg2"];
      expect(parseStartOptions(args).additionalArgs).toEqual(["arg1", "arg2"]);
    });

    test("parses dangerous mode flag", () => {
      expect(parseStartOptions(["--provider", "codex", "--dangerous"])).toMatchObject({
        provider: "codex",
        dangerous: true,
      });
    });
  });

  describe("startSession", () => {
    const options = { provider: "claude-code", dir: "/path/to/repo", socket } as const;

    test("only a flagged start carries the header through workspace and validation checks", async () => {
      const calls: { path: string; header: string | null; body?: unknown }[] = [];
      using _request = spyOn(globalThis, "fetch").mockImplementation((async (
        url: string,
        init: RequestInit
      ) => {
        const path = new URL(url).pathname;
        calls.push({
          path,
          header: new Headers(init.headers).get("X-CodePiper-Launch-ID"),
          ...(init.body && { body: JSON.parse(String(init.body)) }),
        });
        if (path === "/workspaces") return Response.json({ workspaces: [{ id: "demo" }] });
        if (path === "/workspaces/demo") return Response.json({ workspace: { path: "/saved" } });
        if (path.endsWith("validate") || path.endsWith("validate-git"))
          return Response.json({ valid: true, errors: [], warnings: [] });
        return Response.json(
          { session: { id: "demo", provider: "codex", cwd: "/saved" } },
          { status: 201 }
        );
      }) as typeof fetch);
      const args = ["-p", "codex", "--workspace", "demo", "--validate", "--launch-id", launchId];
      await startSession(
        parseStartOptions([...args, "--branch", "topic", "--", "--launch-id", "provider-value"])
      );
      await startSession(parseStartOptions(args));
      await startSession(
        parseStartOptions(["-p", "codex", "-d", "/saved", "--", "--launch-id", "provider-value"])
      );
      const checkout = { branch: "topic", createBranch: false };
      const payload = { provider: "codex", cwd: "/saved" };
      expect(calls).toEqual([
        { path: "/workspaces", header: null },
        { path: "/workspaces/demo", header: null },
        { path: "/sessions/validate-git", header: null, body: { cwd: "/saved", ...checkout } },
        {
          path: "/sessions",
          header: launchId,
          body: { ...payload, worktree: checkout, args: ["--launch-id", "provider-value"] },
        },
        { path: "/workspaces", header: null },
        { path: "/workspaces/demo", header: null },
        { path: "/sessions/validate", header: null, body: { cwd: "/saved" } },
        { path: "/sessions", header: launchId, body: payload },
        {
          path: "/sessions",
          header: null,
          body: { ...payload, args: ["--launch-id", "provider-value"] },
        },
      ]);
    });

    test("distinguishes duplicate reservations from capacity and never retries a lost launch", async () => {
      const args = [
        "-p",
        "codex",
        "--launch-id",
        launchId,
        "--env-set",
        "private-env",
        "--",
        "private-input",
      ];
      using log = spyOn(console, "log").mockImplementation(() => {});
      const lookup = `codepiper sessions --launch-id ${launchId}`;
      for (const [reply, hint] of [
        [
          Response.json(
            { error: "private-error", launch: { launchId, state: "starting" } },
            { status: 409 }
          ),
          "already recorded",
        ],
        [Response.json({ error: "private-error" }, { status: 409 }), "capacity"],
        [Response.json({ error: "private-error" }, { status: 500 }), "Could not confirm"],
        [new Response("private-error", { status: 201 }), "Could not confirm"],
        [new Error("private-error"), "Could not confirm"],
      ] as const) {
        using send = spyOn(globalThis, "fetch").mockImplementation((async (url: string) => {
          if (url.endsWith("/env-sets")) return Response.json({ envSets: [{ id: "private-env" }] });
          if (reply instanceof Error) throw reply;
          return reply;
        }) as typeof fetch);
        const failure = await runStartCommand(args).then(
          () => "",
          (error) => String(error.message)
        );
        expect(send).toHaveBeenCalledTimes(2);
        expect(failure).toContain(hint);
        if (hint !== "capacity") expect(failure).toContain(lookup);
        else expect(failure).not.toContain("already recorded");
        expect(failure).not.toContain("private-");
      }
      expect(log.mock.calls.flat().join("\n")).not.toMatch(/private-|successfully/);
    });

    test("starts OpenCode without a prompt and points to its terminal controls", async () => {
      const cwd = "/tmp/demo project";
      using log = spyOn(console, "log").mockImplementation(() => {});
      using request = spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({ session: { id: "demo", provider: "opencode", cwd } })
      );
      await runStartCommand(["-p", "opencode", "-d", cwd]);
      expect(request).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toEqual({
        provider: "opencode",
        cwd,
      });
      const output = log.mock.calls.flat().join("\n");
      expect(output).toContain("codepiper attach demo");
      expect(output).toContain("/models");
      expect(output).toContain("/sessions");
      expect(output).not.toContain("codepiper logs");
    });

    test("sends POST request to daemon with correct payload", async () => {
      using request = spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({ session: { id: "test-session-id", status: "STARTING" } }, { status: 201 })
      );

      const session = await startSession(options);
      expect(session).toMatchObject({ id: "test-session-id", status: "STARTING" });

      expect(request).toHaveBeenCalledTimes(1);
      const [url, init] = request.mock.calls[0] ?? [];
      expect(url).toBe("http://localhost/sessions");
      expect(init).toMatchObject({ unix: socket, method: "POST" });
      expect(JSON.parse(String(init?.body))).toMatchObject({
        provider: "claude-code",
        cwd: "/path/to/repo",
      });
    });

    test.each([
      [
        "additional args",
        { additionalArgs: ["--verbose", "--debug"] },
        { args: ["--verbose", "--debug"] },
      ],
      [
        "dangerous mode",
        { provider: "codex", dangerous: true },
        { provider: "codex", dangerousMode: true },
      ],
    ] as const)("includes %s in request payload", async (_name, extra, payload) => {
      using request = spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({ session: { id: "test-id" } }, { status: 201 })
      );
      await startSession({ ...options, ...extra });
      expect(request).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toMatchObject(payload);
    });

    test("handles daemon connection error", async () => {
      using _request = spyOn(globalThis, "fetch").mockRejectedValue(
        new Error("ENOENT: no such file or directory")
      );
      await expect(startSession(options)).rejects.toThrow("Failed to connect to daemon");
    });

    test("handles daemon error response", async () => {
      using _request = spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({ error: "Provider not found" }, { status: 400 })
      );
      await expect(startSession(options)).rejects.toThrow("Provider not found");
    });

    test("handles invalid JSON response", async () => {
      using _request = spyOn(globalThis, "fetch").mockResolvedValue(
        new Response("not json", { status: 201 })
      );
      await expect(startSession(options)).rejects.toThrow();
    });
  });
});
