import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { listSessions, parseSessionsOptions, runSessionsCommand } from "./sessions";

const originalFetch = globalThis.fetch;
const launchId = "cf61cfe6-cebf-4eeb-8761-1cc8f819b50f";
const sessionId = "8a31467c-02c9-47ef-9e4e-72d6552cf960";

describe("sessions command", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });
  describe("parseSessionsOptions", () => {
    test("parses default options", () => {
      const args: string[] = [];
      const options = parseSessionsOptions(args);

      expect(options.socket).toBe(process.env.CODEPIPER_SOCKET || "/tmp/codepiper.sock");
      expect(options.format).toBe("table");
    });

    test("parses socket path", () => {
      const args = ["--socket", "/custom/path.sock"];
      const options = parseSessionsOptions(args);

      expect(options.socket).toBe("/custom/path.sock");
    });

    test("parses output format", () => {
      const args1 = ["--format", "json"];
      expect(parseSessionsOptions(args1).format).toBe("json");

      const args2 = ["-f", "table"];
      expect(parseSessionsOptions(args2).format).toBe("table");
    });

    test("validates format value", () => {
      const args = ["--format", "invalid"];
      expect(() => parseSessionsOptions(args)).toThrow("Invalid format");
    });

    test("lookup rejects invalid or repeated references, filters and extra arguments before a request", async () => {
      const send = mock(async () => Response.json({ sessions: [] }));
      globalThis.fetch = send as typeof fetch;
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
      const args = ["--provider", "claude-code"];
      const options = parseSessionsOptions(args);

      expect(options.provider).toBe("claude-code");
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
      globalThis.fetch = mock(async (url: string) => {
        expect(url).toBe("http://localhost/sessions");
        return Response.json({
          sessions: [
            { ...row, cwd: "/temp/a", id: "worker", metadata: { worktree: { repoRoot: path } } },
            { ...row, cwd: path, id: "idle", status: "RUNNING" },
            { ...row, cwd: "/other/one shop", id: "unrelated" },
          ],
        });
      }) as typeof fetch;
      const matches = await listSessions(parseSessionsOptions(["--project", path, "--waiting"]));
      expect(matches.map((s) => s.id)).toEqual(["worker"]);
    });

    test("parses filter by status", () => {
      const args = ["--status", "RUNNING"];
      const options = parseSessionsOptions(args);

      expect(options.status).toBe("RUNNING");
    });
  });

  describe("launch lookup", () => {
    test("a lookup uses one GET on the selected socket and emits only receipt fields", async () => {
      const log = spyOn(console, "log").mockImplementation(() => {});
      const calls: { url: string; init: RequestInit & { unix?: string } }[] = [];
      let state = "registered";
      globalThis.fetch = mock(async (url: string, init: RequestInit & { unix?: string }) => {
        calls.push({ url, init });
        return Response.json({
          launch: { launchId, state, sessionId, private: "private-output" },
          extra: "private-details",
        });
      }) as typeof fetch;
      try {
        for (const [name, flags] of [
          ["registered", ["--json"]],
          ["starting", ["-f", "json"]],
          ["failed", ["--format", "json"]],
          ["interrupted", ["--json"]],
        ] as const) {
          state = name;
          log.mockClear();
          calls.length = 0;
          await runSessionsCommand([
            "--socket",
            "/fake/cli.sock",
            `--launch-id=${launchId}`,
            ...flags,
          ]);
          expect(calls).toHaveLength(1);
          expect(calls[0].url).toBe(`http://localhost/session-launches/${launchId}`);
          expect(calls[0].init).toMatchObject({
            method: "GET",
            unix: "/fake/cli.sock",
            redirect: "error",
          });
          expect(calls[0].init.body).toBeUndefined();
          expect(new Headers(calls[0].init.headers).has("X-CodePiper-Launch-ID")).toBe(false);
          expect(JSON.parse(log.mock.calls.flat().join("\n"))).toEqual({
            launch: { launchId, state, ...(name === "registered" && { sessionId }) },
          });
        }
        for (const [name, hint] of [
          ["registered", sessionId],
          ["starting", "Wait"],
          ["failed", "worktree"],
          ["interrupted", "terminals"],
        ]) {
          log.mockClear();
          state = name;
          await runSessionsCommand(["--launch-id", launchId]);
          const output = log.mock.calls.flat().join("\n");
          expect(output).toContain(name);
          expect(output).toContain(hint);
          expect(output).not.toContain("private-");
          if (name !== "registered") expect(output).not.toContain(sessionId);
        }
      } finally {
        log.mockRestore();
      }
    });

    test("a missing, mismatched or malformed record never falls back to a list or a launch", async () => {
      const log = spyOn(console, "log").mockImplementation(() => {});
      try {
        for (const [response, hint] of [
          [Response.json({ error: "private-detail" }, { status: 404 }), "No launch record found"],
          [Response.json({ error: "private-detail" }, { status: 500 }), "Could not check"],
          [
            Response.json({ launch: { launchId: sessionId, state: "starting" } }),
            "Could not verify",
          ],
          [
            Response.json({
              launch: { launchId, state: "registered", sessionId: "private-value" },
            }),
            "Could not verify",
          ],
          [Response.json({ launch: { launchId, state: "private-value" } }), "Could not verify"],
          [new Response("private-error"), "Could not verify"],
        ] as const) {
          const send = mock(async () => response);
          globalThis.fetch = send as typeof fetch;
          const error = await runSessionsCommand(["--launch-id", launchId, "--json"]).then(
            () => "",
            (reason) => String(reason.message)
          );
          expect(error).toContain(hint);
          expect(error).not.toContain("private-");
          expect(send).toHaveBeenCalledTimes(1);
        }
        expect(log).not.toHaveBeenCalled();
      } finally {
        log.mockRestore();
      }
    });
  });

  describe("listSessions", () => {
    test("fetches sessions from daemon", async () => {
      const mockSessions = [
        {
          id: "session-1",
          provider: "claude-code",
          cwd: "/repo1",
          status: "RUNNING",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          pid: 1234,
        },
        {
          id: "session-2",
          provider: "claude-code",
          cwd: "/repo2",
          status: "STOPPED",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ];

      const mockFetch = mock(async (url: string, options: any) => {
        expect(url).toContain("http://localhost/sessions");
        expect(options.unix).toBe("/tmp/codepiper.sock");
        expect(options.method).toBe("GET");

        return new Response(JSON.stringify({ sessions: mockSessions }), {
          status: 200,
        });
      });

      global.fetch = mockFetch as any;

      const result = await listSessions({
        socket: "/tmp/codepiper.sock",
        format: "table",
      });

      expect(mockFetch).toHaveBeenCalled();
      expect(result).toHaveLength(2);
      expect(result[0].id).toBe("session-1");
      expect(result[1].id).toBe("session-2");
    });

    test("includes query parameters for filters", async () => {
      const mockFetch = mock(async (url: string) => {
        expect(url).toContain("provider=claude-code");
        expect(url).toContain("status=RUNNING");

        return new Response(JSON.stringify({ sessions: [] }), { status: 200 });
      });

      global.fetch = mockFetch as any;

      await listSessions({
        socket: "/tmp/codepiper.sock",
        format: "table",
        provider: "claude-code",
        status: "RUNNING",
      });

      expect(mockFetch).toHaveBeenCalled();
    });

    test("handles empty session list", async () => {
      const mockFetch = mock(async () => {
        return new Response(JSON.stringify({ sessions: [] }), { status: 200 });
      });

      global.fetch = mockFetch as any;

      const result = await listSessions({
        socket: "/tmp/codepiper.sock",
        format: "table",
      });

      expect(result).toHaveLength(0);
    });

    test("handles daemon connection error", async () => {
      const mockFetch = mock(async () => {
        throw new Error("ENOENT: no such file or directory");
      });

      global.fetch = mockFetch as any;

      await expect(
        listSessions({
          socket: "/tmp/codepiper.sock",
          format: "table",
        })
      ).rejects.toThrow("Failed to connect to daemon");
    });

    test("handles daemon error response", async () => {
      const mockFetch = mock(async () => {
        return new Response(
          JSON.stringify({
            error: "Internal server error",
          }),
          { status: 500 }
        );
      });

      global.fetch = mockFetch as any;

      await expect(
        listSessions({
          socket: "/tmp/codepiper.sock",
          format: "table",
        })
      ).rejects.toThrow("Internal server error");
    });
  });
});
