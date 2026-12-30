import { describe, expect, spyOn, test } from "bun:test";
import { listSessions, parseSessionsOptions, runSessionsCommand } from "./sessions";

const launchId = "cf61cfe6-cebf-4eeb-8761-1cc8f819b50f";
const sessionId = "8a31467c-02c9-47ef-9e4e-72d6552cf960";

describe("sessions command", () => {
  describe("parseSessionsOptions", () => {
    test("parses default options", () => {
      expect(parseSessionsOptions([]).format).toBe("table");
    });

    test("parses output format", () => {
      expect(parseSessionsOptions(["--format", "json"]).format).toBe("json");
      expect(parseSessionsOptions(["-f", "table"]).format).toBe("table");
    });

    test("validates format value", () => {
      expect(() => parseSessionsOptions(["--format", "invalid"])).toThrow("Invalid format");
    });

    test("lookup rejects invalid or repeated references, filters and extra arguments before a request", async () => {
      using send = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ sessions: [] }));
      for (const args of [
        ["--launch-id"],
        ["--launch-id="],
        ["--launch-id", "../sessions"],
        ["--launch-id", launchId.toUpperCase()],
        ["--launch-id", launchId.replace("-8761-", "-6761-")],
        ["--launch-id", launchId, "--launch-id", launchId],
        [`--launch-id=${launchId}`, "--launch-id", sessionId],
        ["--launch-id", launchId, "--provider", "codex"],
        ["--status", "STOPPED", "--launch-id", launchId],
        ["-p", "--launch-id", launchId],
        ["--launch-id", launchId, "--socket", `--launch-id=${sessionId}`],
        ["--launch-id", launchId, "--json", "-f", "table"],
        ["--launch-id", launchId, "unexpected"],
        ["--launch-id", launchId, "--unknown"],
      ]) {
        await expect(runSessionsCommand(args)).rejects.toThrow();
      }
      expect(send).not.toHaveBeenCalled();
    });

    test("parses filter by provider", () => {
      expect(parseSessionsOptions(["--provider", "claude-code"]).provider).toBe("claude-code");
    });

    test("a project resolves locally and combines with other filters on older daemons", async () => {
      expect(parseSessionsOptions(["--project", "."]).project).toBe(process.cwd());
      const path = "/projects/one shop";
      expect(() => parseSessionsOptions(["--project", path, "--project", "."])).toThrow();
      expect(() => parseSessionsOptions(["--launch-id", launchId, "--project", "."])).toThrow();
      expect(() => parseSessionsOptions(["--project", "--waiting"])).toThrow();
      const row = {
        provider: "codex",
        status: "NEEDS_INPUT",
        createdAt: new Date(1),
        updatedAt: new Date(2),
      };
      using request = spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({
          sessions: [
            { ...row, cwd: "/temp/a", id: "worker", metadata: { worktree: { repoRoot: path } } },
            { ...row, cwd: path, id: "idle", status: "RUNNING" },
            { ...row, cwd: "/other/one shop", id: "unrelated" },
          ],
        })
      );
      const matches = await listSessions(parseSessionsOptions(["--project", path, "--waiting"]));
      expect(request.mock.calls.map(([url]) => url)).toEqual(["http://localhost/sessions"]);
      expect(matches.map((s) => s.id)).toEqual(["worker"]);
    });

    test("parses filter by status", () => {
      expect(parseSessionsOptions(["--status", "RUNNING"]).status).toBe("RUNNING");
    });
  });

  describe("launch lookup", () => {
    test("a lookup uses one GET on the selected socket and emits only receipt fields", async () => {
      using log = spyOn(console, "log").mockImplementation(() => {});
      let state = "registered";
      using request = spyOn(globalThis, "fetch").mockImplementation((async () =>
        Response.json({
          launch: { launchId, state, sessionId, private: "private-output" },
          extra: "private-details",
        })) as typeof fetch);
      for (const [name, flags] of [
        ["registered", ["--json"]],
        ["starting", ["-f", "json"]],
        ["failed", ["--format", "json"]],
        ["interrupted", ["--json"]],
      ] as const) {
        state = name;
        log.mockClear();
        request.mockClear();
        await runSessionsCommand([
          "--socket",
          "/fake/cli.sock",
          `--launch-id=${launchId}`,
          ...flags,
        ]);
        expect(request).toHaveBeenCalledTimes(1);
        const [url, init] = request.mock.calls[0] ?? [];
        expect(url).toBe(`http://localhost/session-launches/${launchId}`);
        expect(init).toMatchObject({ method: "GET", unix: "/fake/cli.sock", redirect: "error" });
        expect(init?.body).toBeUndefined();
        expect(new Headers(init?.headers).has("X-CodePiper-Launch-ID")).toBe(false);
        expect(JSON.parse(log.mock.calls.flat().join("\n"))).toEqual({
          launch: { launchId, state, ...(name === "registered" && { sessionId }) },
        });
      }
      for (const [name, hint] of [
        ["registered", sessionId],
        ["starting", "Wait"],
        ["failed", "worktree"],
        ["interrupted", "terminals"],
      ] as const) {
        log.mockClear();
        state = name;
        await runSessionsCommand(["--launch-id", launchId]);
        const output = log.mock.calls.flat().join("\n");
        expect(output).toContain(name);
        expect(output).toContain(hint);
        expect(output).not.toContain("private-");
        if (name !== "registered") expect(output).not.toContain(sessionId);
      }
    });

    test("a missing, mismatched or malformed record never falls back to a list or a launch", async () => {
      using log = spyOn(console, "log").mockImplementation(() => {});
      for (const [response, hint] of [
        [Response.json({ error: "private-detail" }, { status: 404 }), "No launch record found"],
        [Response.json({ error: "private-detail" }, { status: 500 }), "Could not check"],
        [Response.json({ launch: { launchId: sessionId, state: "starting" } }), "Could not verify"],
        [
          Response.json({ launch: { launchId, state: "registered", sessionId: "private-value" } }),
          "Could not verify",
        ],
        [Response.json({ launch: { launchId, state: "private-value" } }), "Could not verify"],
        [new Response("private-error"), "Could not verify"],
      ] as const) {
        using send = spyOn(globalThis, "fetch").mockResolvedValue(response);
        const error = await runSessionsCommand(["--launch-id", launchId, "--json"]).then(
          () => "",
          (reason) => String(reason.message)
        );
        expect(error).toContain(hint);
        expect(error).not.toContain("private-");
        expect(send).toHaveBeenCalledTimes(1);
      }
      expect(log).not.toHaveBeenCalled();
    });
  });

  describe("listSessions", () => {
    const options = { socket: "/tmp/codepiper.sock", format: "table" } as const;

    test("fetches sessions from daemon", async () => {
      const now = new Date().toISOString();
      const row = { provider: "claude-code", createdAt: now, updatedAt: now };
      using request = spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({
          sessions: [
            { ...row, id: "session-1", cwd: "/repo1", status: "RUNNING", pid: 1234 },
            { ...row, id: "session-2", cwd: "/repo2", status: "STOPPED" },
          ],
        })
      );
      const result = await listSessions(options);
      expect(request).toHaveBeenCalledTimes(1);
      const [url, init] = request.mock.calls[0] ?? [];
      expect(url).toContain("http://localhost/sessions");
      expect(init).toMatchObject({ unix: "/tmp/codepiper.sock", method: "GET" });
      expect(result.map(({ id }) => id)).toEqual(["session-1", "session-2"]);
    });

    test("includes query parameters for filters", async () => {
      using request = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ sessions: [] }));
      await listSessions({ ...options, provider: "claude-code", status: "RUNNING" });
      expect(request).toHaveBeenCalledTimes(1);
      const [url] = request.mock.calls[0] ?? [];
      expect(url).toContain("provider=claude-code");
      expect(url).toContain("status=RUNNING");
    });

    test("handles empty session list", async () => {
      using _request = spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({ sessions: [] })
      );
      expect(await listSessions(options)).toHaveLength(0);
    });

    test("handles daemon connection error", async () => {
      using _request = spyOn(globalThis, "fetch").mockRejectedValue(
        new Error("ENOENT: no such file or directory")
      );
      await expect(listSessions(options)).rejects.toThrow("Failed to connect to daemon");
    });

    test("handles daemon error response", async () => {
      using _request = spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({ error: "Internal server error" }, { status: 500 })
      );
      await expect(listSessions(options)).rejects.toThrow("Internal server error");
    });
  });
});
