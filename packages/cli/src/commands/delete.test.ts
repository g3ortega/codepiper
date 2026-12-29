import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { runDeleteCommand } from "./delete";

const savedFetch = globalThis.fetch;
const socket = "/tmp/fixture.sock";
const id = "a34b6bce-1550-4798-806e-26768cfa47cd";
let calls: string[];
let reply: () => Response;

beforeEach(() => {
  calls = [];
  reply = () => Response.json({ deleted: true });
  spyOn(console, "log").mockImplementation(() => {});
  globalThis.fetch = mock(async (url: string, options: RequestInit & { unix: string }) => {
    expect(options.unix).toBe(socket);
    calls.push(`${options.method ?? "GET"} ${new URL(url).pathname}`);
    if (options.method === "DELETE") return reply();
    if (url.endsWith("/sessions")) return Response.json({ sessions: [{ id, cwd: "/work" }] });
    return Response.json({ session: { id, provider: "codex", cwd: "/tmp", status: "STOPPED" } });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = savedFetch;
  mock.restore();
});

test("asks once, and deletes only after a yes", async () => {
  const answers = [false, true];
  const ask = mock((_question: string) => answers.shift() === true);
  await runDeleteCommand([id, "-s", socket], ask);
  expect(calls).toEqual([`GET /sessions/${id}`]);
  await runDeleteCommand([id.slice(0, 8), "-s", socket], ask);
  expect(calls.at(-1)).toBe(`DELETE /sessions/${id}`);
  expect(ask.mock.calls[1]?.[0]).toContain(id);
});

test("skips the question with --yes and never guesses an answer without a terminal", async () => {
  await runDeleteCommand([id, "--yes", "-s", socket], () => {
    throw new Error("Unexpected question");
  });
  expect(calls).toEqual([`DELETE /sessions/${id}`]);
  if (!process.stdin.isTTY)
    await expect(runDeleteCommand([id, "-s", socket])).rejects.toThrow("--yes");
  expect(calls.filter((call) => call.startsWith("DELETE"))).toHaveLength(1);
});

test("rejects bad arguments before any request and reports the daemon's refusal", async () => {
  for (const args of [[], [id, "extra"], [id, "--force"], [id, "-y", "--yes"]])
    await expect(runDeleteCommand(args)).rejects.toThrow();
  expect(calls).toEqual([]);
  reply = () => Response.json({ error: "This history is kept." }, { status: 409 });
  await expect(runDeleteCommand([id, "--yes", "-s", socket])).rejects.toThrow("is kept");
  reply = () => Response.json({});
  await expect(runDeleteCommand([id, "--yes", "-s", socket])).rejects.toThrow("confirm");
});
