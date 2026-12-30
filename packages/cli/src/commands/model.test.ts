import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { runModelCommand } from "./model";
import { parseParallel, runParallelCommand } from "./parallel";
import { runProvidersCommand } from "./providers";
import { parseStartOptions, startSession } from "./start";

const originalFetch = globalThis.fetch;
const socket = "/tmp/fixture.sock";
const launchHints = { model: { efforts: ["high"] } };
const start = ["-p", "claude", "--model", "sonnet", "--effort=high", "-s", socket];
const parallel = [
  "start",
  "-p",
  "codex",
  "--model",
  "first",
  "-p",
  "opencode",
  "-p",
  "codex",
  "--effort=high",
  "--model=second",
  "-s",
  socket,
];
const choices = [{ model: "first" }, null, { model: "second", effort: "high" }];

describe("CLI launch models", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
    mock.restore();
  });

  test("retains raw arguments with no selection and rejects ambiguous settings", () => {
    expect(parseStartOptions(["-p", "codex", "--", "--model", "raw"])).toMatchObject({
      additionalArgs: ["--model", "raw"],
    });
    expect(parseStartOptions(start)).toMatchObject({
      provider: "claude-code",
      model: "sonnet",
      effort: "high",
    });
    for (const args of [
      ["--model"],
      ["--model="],
      ["--effort", "typo"],
      ["--model", "a", "--model", "b"],
      ["--effort", "high", "--", "-m", "raw"],
    ]) {
      expect(() => parseStartOptions(["-p", "codex", ...args])).toThrow();
    }
    expect(() => parseStartOptions(["-p", "opencode", "--model", "x"])).toThrow("/models");
    const fallback = ["--fallback-model", "sonnet,haiku"];
    expect(parseStartOptions(["-p", "claude", ...fallback])).toMatchObject({
      fallbackModels: ["sonnet", "haiku"],
    });
    expect(() => parseStartOptions(["-p", "codex", ...fallback])).toThrow("Claude Code");
    expect(parseParallel(parallel).models).toEqual(choices);
    expect(parseParallel(["start", "-p", "codex", "-p", "codex"]).models).toBeUndefined();
    expect(() => parseParallel(["--model", "early", ...parallel])).toThrow("after");
    expect(() => parseParallel([...parallel, "--model", "duplicate"])).toThrow("only once");
  });

  test("does not send a live switch request or launch on a daemon that ignores model settings", async () => {
    const requests = mock(async () =>
      Response.json({ providers: [{ id: "claude-code" }, { id: "codex" }] })
    );
    globalThis.fetch = requests as typeof fetch;
    await expect(runModelCommand(["id", "sonnet"])).rejects.toThrow("/model");
    expect(requests).not.toHaveBeenCalled();
    await expect(startSession(parseStartOptions(start))).rejects.toThrow("daemon");
    await expect(runParallelCommand(parallel)).rejects.toThrow("daemon");
    expect(requests).toHaveBeenCalledTimes(2);
  });

  test("passes exact settings to each launch through the chosen socket", async () => {
    spyOn(console, "log").mockImplementation(() => {});
    const posted: unknown[] = [];
    globalThis.fetch = mock(async (url: string, opts: RequestInit & { unix: string }) => {
      expect(opts.unix).toBe(socket);
      if (url.endsWith("/providers"))
        return Response.json({
          providers: [
            { id: "claude-code", launchHints },
            { id: "codex", launchHints },
          ],
        });
      expect(opts.method).toBe("POST");
      posted.push(JSON.parse(String(opts.body)));
      if (url.endsWith("/parallel")) return Response.json({ failures: [] });
      return Response.json({ session: { id: "id" } });
    }) as typeof fetch;
    await startSession(parseStartOptions([...start, "--billing", "api"]));
    await runParallelCommand([...parallel, "--json"]);
    expect(posted).toMatchObject([
      { provider: "claude-code", model: "sonnet", effort: "high", billingMode: "api" },
      { providers: ["codex", "opencode", "codex"], models: choices },
    ]);
  });

  test("does not trust an old model cache as a transcript reading", async () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    globalThis.fetch = mock(async () => Response.json({ model: "stale" })) as typeof fetch;
    await runModelCommand(["7d3f7f0a-9a44-4d6f-9c1c-2f1c5a1f0e01"]);
    const output = log.mock.calls.flat().join("\n");
    expect(output).toContain("unknown");
    expect(output).not.toContain("stale");
  });

  test("shows earlier replies without printing invalid provider data", async () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    const observedAt = "2026-06-01T01:02:03.000Z";
    globalThis.fetch = mock(async () =>
      Response.json({
        provider: "claude-code",
        model: "sonnet",
        source: "transcript",
        previous: [
          null,
          { model: "private\ntext", observedAt },
          { model: "haiku", observedAt: "invalid" },
          { model: "opus", observedAt, eventId: 42 },
        ],
      })
    ) as typeof fetch;
    await runModelCommand(["7d3f7f0a-9a44-4d6f-9c1c-2f1c5a1f0e01"]);
    const output = log.mock.calls.flat().join("\n");
    expect(output).toContain(`Earlier reply: opus (${observedAt})`);
    expect(output).not.toContain("private");
    expect(output).not.toContain("haiku");
  });

  test("lists only bundled models on demand in the selected format", async () => {
    const models = [{ id: "example", efforts: ["high"], defaultEffort: "high" }];
    const log = spyOn(console, "log").mockImplementation(() => {});
    globalThis.fetch = mock(async (url: string) => {
      expect(url).toBe("http://localhost/providers/codex/models");
      return Response.json({ models });
    }) as typeof fetch;
    await runProvidersCommand(["--models", "codex", "--format", "json"]);
    expect(JSON.parse(log.mock.calls.flat().join(""))).toEqual(models);
    await expect(runProvidersCommand(["--models", "claude-code"])).rejects.toThrow("codex");
  });
});
