import { describe, expect, spyOn, test } from "bun:test";
import { listProviders, parseProvidersOptions, runProvidersCommand } from "./providers";

describe("providers command", () => {
  describe("parseProvidersOptions", () => {
    test("parses default options", () => {
      expect(parseProvidersOptions([]).format).toBe("table");
    });

    test("parses format after a socket", () => {
      const args = ["--socket", "/tmp/custom.sock", "--format", "json"];
      expect(parseProvidersOptions(args).format).toBe("json");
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
      using _request = spyOn(globalThis, "fetch").mockImplementation((async () =>
        Response.json({ providers })) as typeof fetch);
      using log = spyOn(console, "log").mockImplementation(() => {});
      await runProvidersCommand([]);
      expect(log.mock.calls.flat().join("\n")).toContain(
        "OpenCode supports new interactive terminals only."
      );
      log.mockClear();
      await runProvidersCommand(["--format", "json"]);
      expect(log).toHaveBeenCalledTimes(1);
      expect(JSON.parse(log.mock.calls[0]?.[0])).toEqual(providers);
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
      using _request = spyOn(globalThis, "fetch").mockImplementation((async () =>
        Response.json({ providers })) as typeof fetch);
      using log = spyOn(console, "log").mockImplementation(() => {});
      await runProvidersCommand([]);
      const table = log.mock.calls.flat().join("\n");
      expect(table).toContain("no claude");
      expect(table).toContain("found");
      expect(table).toContain("unknown");
      expect(table).toContain("codepiper doctor");
      log.mockClear();
      await runProvidersCommand(["--format", "json"]);
      expect(JSON.parse(log.mock.calls[0]?.[0])).toEqual(providers);
    });

    test("returns providers from daemon", async () => {
      const provider = { id: "claude-code", capabilities: { nativeHooks: true } };
      using request = spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({ providers: [provider] })
      );

      expect(await listProviders({ socket: "/tmp/codepiper.sock", format: "table" })).toEqual([
        provider,
      ]);

      expect(request).toHaveBeenCalledTimes(1);
      const [url, init] = request.mock.calls[0] ?? [];
      expect(url).toBe("http://localhost/providers");
      expect(init).toMatchObject({ unix: "/tmp/codepiper.sock", method: "GET" });
    });

    test("throws daemon connection error", async () => {
      using _request = spyOn(globalThis, "fetch").mockRejectedValue(
        new Error("ENOENT: no such file or directory")
      );
      await expect(
        listProviders({ socket: "/tmp/codepiper.sock", format: "table" })
      ).rejects.toThrow("Failed to connect to daemon at /tmp/codepiper.sock");
    });
  });
});
