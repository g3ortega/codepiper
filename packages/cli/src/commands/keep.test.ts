import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { runKeepCommand } from "./keep";
import { listSessions, parseSessionsOptions } from "./sessions";

const savedFetch = globalThis.fetch;
const socket = "/tmp/fixture.sock";
const id = "a34b6bce-1550-4798-806e-26768cfa47cd";

describe("kept sessions", () => {
  afterEach(() => {
    globalThis.fetch = savedFetch;
    mock.restore();
  });
  test("keeps a short ID on the selected daemon and lets the same history expire again", async () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    const edits: unknown[] = [];
    globalThis.fetch = mock(async (url: string, options: RequestInit & { unix: string }) => {
      expect(options.unix).toBe(socket);
      if (url === "http://localhost/sessions")
        return Response.json({ sessions: [{ id, cwd: "/work" }] });
      expect(url).toBe(`http://localhost/sessions/${id}/keep`);
      expect(options.method).toBe("PUT");
      const body = JSON.parse(String(options.body));
      edits.push(body);
      return Response.json(body);
    }) as typeof fetch;
    await runKeepCommand(["-s", socket, id.slice(0, 8)]);
    await runKeepCommand([id, "--socket", socket, "--off"]);
    expect(edits).toEqual([{ kept: true }, { kept: false }]);
    expect(log.mock.calls.flat().join("\n")).toContain("next cleanup");
  });
  test("rejects ambiguous IDs, bad options and false acknowledgements", async () => {
    const send = mock(async () => Response.json({ kept: false }));
    globalThis.fetch = send as typeof fetch;
    for (const args of [
      [],
      [id, "extra"],
      [id, "--off", "--off"],
      [id, "-s", ""],
      [id, "--unknown"],
      [id, "-s", socket, "--socket", socket],
    ]) {
      await expect(runKeepCommand(args)).rejects.toThrow();
    }
    expect(send).not.toHaveBeenCalled();
    await expect(runKeepCommand([id])).rejects.toThrow("confirm");
    globalThis.fetch = mock(async () =>
      Response.json({
        sessions: [
          { id, cwd: "/work" },
          { id: `${id.slice(0, 8)}-extra`, cwd: "/work" },
        ],
      })
    ) as typeof fetch;
    await expect(runKeepCommand([id.slice(0, 8)])).rejects.toThrow("More than one");
  });
  test("combines --kept with provider and status filters and rejects a legacy unfiltered response", async () => {
    const filters = parseSessionsOptions([
      "--kept",
      "-p",
      "codex",
      "--status",
      "STOPPED",
      "--json",
      "-s",
      socket,
    ]);
    expect(() => parseSessionsOptions(["--kept", "--kept"])).toThrow();
    expect(() => parseSessionsOptions(["--launch-id", id, "--kept"])).toThrow();
    globalThis.fetch = mock(async (url: string, options: RequestInit & { unix: string }) => {
      expect(options.unix).toBe(socket);
      expect(Object.fromEntries(new URL(url).searchParams)).toEqual({
        kept: "1",
        provider: "codex",
        status: "STOPPED",
      });
      return Response.json({
        sessions: [{ id, kept: true, status: "STOPPED", provider: "codex", cwd: "/tmp" }],
      });
    }) as typeof fetch;
    expect(await listSessions(filters)).toMatchObject([{ id, kept: true }]);
    globalThis.fetch = mock(async () => Response.json({ sessions: [{ id }] })) as typeof fetch;
    await expect(listSessions(filters)).rejects.toThrow("--kept");
  });
});
