import { describe, expect, test } from "bun:test";
import { parseParallel } from "./parallel";

const id = "03a251e6-4c06-476d-86cb-7bd3ce03b4cb";
describe("parallel CLI arguments", () => {
  test("defaults to listing on the chosen socket", () => {
    const args = parseParallel(["-s", "/tmp/run.sock", "--json"]);
    expect(args.action).toBe("list");
    expect(args.values.socket).toBe("/tmp/run.sock");
    expect(args.values.json).toBe(true);
  });
  test("preserves order, repeated providers and literal paths", () => {
    const args = parseParallel([
      "start",
      "-p",
      "codex",
      "-p",
      "opencode",
      "--provider",
      "codex",
      "--base",
      "HEAD~2",
      "-d",
      "some repo",
    ]);
    expect(args.providers).toEqual(["codex", "opencode", "codex"]);
    expect(args.values.base).toBe("HEAD~2");
    expect(args.values.dir).toBe("some repo");
    expect(parseParallel(["diff", id, "--right", "2", "--path", " src/[x].ts "]).values.path).toBe(
      " src/[x].ts "
    );
  });
  test("rejects invalid commands, unsafe implicit input and ambiguous switches before contacting the daemon", () => {
    for (const args of [
      ["start"],
      ["start", "-p", "codex"],
      ["start", "-p", "codex", "-p", "other"],
      ["start", ...Array(5).fill(["-p", "codex"]).flat()],
      ["start", "-p", "codex", "-p", "codex", "prompt"],
      ["start", "--prompt", "do it"],
      ["show", "short"],
      ["show", id, "-p", "codex"],
      ["diff", id, "--path", "f"],
      ["report", id],
      ["report", id, "--out", "f", "--right", "1"],
      ["list", "--base", "main"],
      ["constructor"],
      ["__proto__"],
    ])
      expect(() => parseParallel(args)).toThrow();
  });
});
