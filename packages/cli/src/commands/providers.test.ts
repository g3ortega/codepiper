import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { listProviders, parseProvidersOptions, runProvidersCommand } from "./providers";

const originalFetch = globalThis.fetch;

describe("providers command", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe("parseProvidersOptions", () => {
    test("parses default options", () => {
      const options = parseProvidersOptions([]);
      expect(options.socket).toBe(process.env.CODEPIPER_SOCKET || "/tmp/codepiper.sock");
      expect(options.format).toBe("table");
    });

    test("parses socket and format", () => {
      const options = parseProvidersOptions(["--socket", "/tmp/custom.sock", "--format", "json"]);
      expect(options.socket).toBe("/tmp/custom.sock");
      expect(options.format).toBe("json");
    });

    test("rejects invalid format", () => {
      expect(() => parseProvidersOptions(["--format", "yaml"])).toThrow(
        "Invalid format: yaml. Valid options: table, json"
      );
    });
  });

  describe("listProviders", () => {
    test("explains interactive-only providers without changing JSON output", async () => {
      const providers = [
        {
          id: "opencode",
          label: "OpenCode",
          runtime: "tmux",
          capabilities: {
            interactiveOnly: true,
            policyChannel: "input-preflight",
            metricsChannel: "none",
          },
        },
      ];
      globalThis.fetch = mock(async () => Response.json({ providers })) as typeof fetch;
      const log = spyOn(console, "log").mockImplementation(() => {});
      try {
        await runProvidersCommand([]);
        expect(log.mock.calls.flat().join("\n")).toContain(
          "OpenCode supports new interactive terminals only."
        );
        log.mockClear();
        await runProvidersCommand(["--format", "json"]);
        expect(log).toHaveBeenCalledTimes(1);
        expect(JSON.parse(log.mock.calls[0][0])).toEqual(providers);
      } finally {
        log.mockRestore();
      }
    });

    test("distinguishes missing commands from unknown status without changing JSON", async () => {
      const providers = [
        { id: "claude-code", availability: { command: "claude", onPath: false, tmuxOnPath: true } },
        { id: "codex", availability: { command: "codex", onPath: true, tmuxOnPath: true } },
        { id: "opencode" },
      ].map((item) => ({
        ...item,
        runtime: "tmux",
        capabilities: { policyChannel: "none", metricsChannel: "none" },
      }));
      globalThis.fetch = mock(async () => Response.json({ providers })) as typeof fetch;
      const log = spyOn(console, "log").mockImplementation(() => {});
      try {
        await runProvidersCommand([]);
        const table = log.mock.calls.flat().join("\n");
        expect(table).toContain("no claude");
        expect(table).toContain("found");
        expect(table).toContain("unknown");
        expect(table).toContain("codepiper doctor");
        log.mockClear();
        await runProvidersCommand(["--format", "json"]);
        expect(JSON.parse(log.mock.calls[0][0])).toEqual(providers);
      } finally {
        log.mockRestore();
      }
    });

    test("returns providers from daemon", async () => {
      globalThis.fetch = mock(async (url: string, options: any) => {
        expect(url).toBe("http://localhost/providers");
        expect(options.unix).toBe("/tmp/codepiper.sock");
        expect(options.method).toBe("GET");
        return new Response(
          JSON.stringify({
            providers: [
              {
                id: "claude-code",
                label: "Claude Code",
                runtime: "tmux",
                capabilities: {
                  nativeHooks: true,
                  supportsDangerousMode: true,
                  supportsModelSwitch: false,
                  supportsTranscriptTailing: true,
                  supportsTmuxAdoption: true,
                  policyChannel: "native-hooks",
                  metricsChannel: "transcript",
                },
              },
            ],
          }),
          { status: 200 }
        );
      }) as any;

      const providers = await listProviders({
        socket: "/tmp/codepiper.sock",
        format: "table",
      });

      expect(providers).toHaveLength(1);
      expect(providers[0]?.id).toBe("claude-code");
      expect(providers[0]?.capabilities.nativeHooks).toBe(true);
    });

    test("throws daemon connection error", async () => {
      globalThis.fetch = mock(async () => {
        throw new Error("ENOENT: no such file or directory");
      }) as any;

      await expect(
        listProviders({
          socket: "/tmp/codepiper.sock",
          format: "table",
        })
      ).rejects.toThrow("Failed to connect to daemon at /tmp/codepiper.sock");
    });
  });
});
