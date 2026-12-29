import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { runRenameCommand, runResumeCommand, runTagCommand } from "./session";

const savedFetch = globalThis.fetch;
const id = "a34b6bce-1550-4798-806e-26768cfa47cd";
const session = {
  id,
  provider: "codex",
  cwd: "/work/api",
  status: "STOPPED",
  tags: ["old", "api"],
};
let calls: [string, unknown][];
let log: ReturnType<typeof spyOn>;

beforeEach(() => {
  calls = [];
  log = spyOn(console, "log").mockImplementation(() => {});
  globalThis.fetch = mock(async (url: string, options: RequestInit) => {
    const { pathname } = new URL(url);
    if (pathname === "/sessions") return Response.json({ sessions: [session] });
    if (!options.body) return Response.json({ session });
    const body = JSON.parse(String(options.body));
    calls.push([`${options.method} ${pathname}`, body]);
    return Response.json({ session, ...body });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = savedFetch;
  mock.restore();
});

test("renames a session that is addressed by its folder name", async () => {
  await runRenameCommand(["api", "Fix", "login"]);
  await runRenameCommand([id, "--clear"]);
  expect(calls).toEqual([
    [`PUT /sessions/${id}/name`, { name: "Fix login" }],
    [`PUT /sessions/${id}/name`, { name: null }],
  ]);
  for (const args of [[], [id], [id, "name", "--clear"]])
    await expect(runRenameCommand(args)).rejects.toThrow("Usage");
});

test("adds and removes tags without losing the others", async () => {
  await runTagCommand(["api"]);
  expect(calls).toEqual([]);
  await runTagCommand(["api", "urgent", "--remove", "OLD"]);
  expect(calls).toEqual([[`PUT /sessions/${id}/tags`, { tags: ["api", "urgent"] }]]);
  expect(log.mock.calls).toEqual([["old, api"], ["api, urgent"]]);
});

test("resumes with the conversation's own model unless another is chosen", async () => {
  await runResumeCommand(["a34b"]);
  await runResumeCommand(["a34b", "--model", "opus", "--restart"]);
  expect(calls).toEqual([
    [`POST /sessions/${id}/resume`, {}],
    [`POST /sessions/${id}/resume`, { model: "opus", restart: true }],
  ]);
});
