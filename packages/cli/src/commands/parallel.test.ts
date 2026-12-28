import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseParallel } from "./parallel";

const id = "03a251e6-4c06-476d-86cb-7bd3ce03b4cb";
const launchId = "9597b1e6-c0d5-4b7c-9ed2-6893548d99ba";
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
  test("allows one canonical launch ID on start and list only", () => {
    const start = ["start", "-p", "codex", "-p", "opencode"];
    expect(parseParallel([...start, "--launch-id", launchId]).values["launch-id"]).toBe(launchId);
    expect(parseParallel(["list", `--launch-id=${launchId}`]).values["launch-id"]).toBe(launchId);
    expect(parseParallel(["--launch-id", launchId]).action).toBe("list");
    for (const value of [
      "",
      "not-a-uuid",
      launchId.toUpperCase(),
      ` ${launchId}`,
      launchId.replace("-4b7c-", "-7b7c-"),
      launchId.replace("-9ed2-", "-ded2-"),
    ]) {
      expect(() => parseParallel([...start, `--launch-id=${value}`])).toThrow("lowercase UUID v4");
    }
    expect(() => parseParallel(["list", "--launch-id"])).toThrow();
    expect(() => parseParallel(["list", "--launch-id", launchId, "--launch-id", launchId])).toThrow(
      "only once"
    );
    expect(() => parseParallel([...start, `--launch-id=${launchId}`, "--launch-id", id])).toThrow(
      "only once"
    );
    for (const command of [
      ["show", id],
      ["diff", id, "--path", "file", "--right", "2"],
      ["report", id, "--out", "report.zip"],
    ]) {
      expect(() => parseParallel([...command, "--launch-id", launchId])).toThrow(
        "--launch-id is not valid"
      );
    }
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
      ["list", "--socket", "  "],
      ["constructor"],
      ["__proto__"],
    ])
      expect(() => parseParallel(args)).toThrow();
  });
});

function cliFixture() {
  const dir = mkdtempSync(join(tmpdir(), "cp-cli-run-"));
  const socket = join(dir, "api.sock");
  const cli = async (...args: string[]) => {
    const proc = Bun.spawn(
      [
        process.execPath,
        join(import.meta.dir, "../main.ts"),
        "parallel",
        ...args,
        "--socket",
        socket,
      ],
      {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        env: { HOME: dir, PATH: process.env.PATH },
      }
    );
    return Promise.allKeyed({
      code: proc.exited,
      out: new Response(proc.stdout).text(),
      err: new Response(proc.stderr).text(),
    });
  };
  return { dir, socket, cli };
}

test("the CLI prints a recoverable 500, shows checkout-only candidates and requests their diff", async () => {
  const { dir, socket, cli } = cliFixture();
  const slots = ["codex", "opencode"].map((provider, index) => ({
    id: crypto.randomUUID(),
    index,
    provider,
    branch: `codepiper/${id.slice(0, 12)}/${index + 1}-${provider}`,
    cwd: join(dir, "retained space", String(index)),
    state: "failed",
  }));
  const group = {
    id,
    label: "Recovery",
    providers: ["codex", "opencode"],
    baseCommit: "a".repeat(40),
    createdAt: new Date().toISOString(),
    repoRoot: dir,
    slots,
    members: [],
  };
  const launch = {
    error: "No terminal started.",
    group,
    dirtySource: false,
    failures: slots.map(({ index, branch, cwd }) => ({ index, branch, cwd })),
  };
  let invalid = false;
  let diffSide: string | null = null;
  const server = Bun.serve({
    unix: socket,
    fetch(req) {
      const { pathname, searchParams } = new URL(req.url);
      if (req.method === "POST") {
        return Response.json(invalid ? { error: "No reservation", group: { id } } : launch, {
          status: 500,
        });
      }
      if (pathname === "/parallel") return Response.json({ groups: [group] });
      if (pathname === `/parallel/${id}/diff`) {
        diffSide = searchParams.get("right");
        return Response.json({ patch: "+fixture\n" });
      }
      return Response.json({
        ...group,
        slots: slots.map((slot, index) => ({ ...slot, checkout: index ? "available" : "missing" })),
        retained: [
          {
            ...slots[1],
            head: group.baseCommit,
            currentBranch: slots[1]?.branch,
            files: [],
            untracked: ["note.txt"],
          },
        ],
        overlaps: [],
      });
    },
  });
  try {
    const args = ["start", "-p", "codex", "-p", "opencode"];
    const json = await cli(...args, "--json");
    expect(json.code).toBe(1);
    expect(JSON.parse(json.out)).toEqual(launch);
    const human = await cli(...args);
    expect(human.code).toBe(1);
    expect(human.out).toContain(`parallel show ${id}`);
    expect(human.out).not.toContain("attach");
    expect(human.err).toContain("No terminal started");
    const list = await cli("list");
    expect(list.out).toContain("2. opencode failed");
    const show = await cli("show", id);
    expect(show.code).toBe(0);
    expect(show.out).toContain("checkout missing");
    expect(show.out).toContain("checkout available");
    expect(show.out).toContain("note.txt");
    const diff = await cli("diff", id, "--right", "2", "--path", "main.ts");
    expect(diff.out).toBe("+fixture\n");
    expect(diffSide).toBe(slots[1]?.id);
    invalid = true;
    const malformed = await cli(...args, "--json");
    expect(malformed.code).toBe(1);
    expect(malformed.out).toBe("");
    expect(malformed.err).toContain("No reservation");
  } finally {
    await server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);

test("an opt-in launch header and a read-only lookup recover one run without launching again", async () => {
  const { dir, socket, cli } = cliFixture();
  const providers = ["codex", "opencode"];
  const legacy = {
    id: launchId,
    label: "Legacy",
    providers,
    repoRoot: dir,
    baseCommit: "a".repeat(40),
    createdAt: new Date().toISOString(),
    members: providers.map((provider, index) => ({
      index,
      provider,
      status: "RUNNING",
      id: crypto.randomUUID(),
      branch: `test/${index}`,
      cwd: join(dir, String(index)),
    })),
  };
  const found = { ...legacy, id, label: "Recovered", launchId };
  const groups = [
    legacy,
    found,
    { ...legacy, id: crypto.randomUUID(), launchId: crypto.randomUUID() },
  ];
  const starts: { header: string | null; body: unknown }[] = [];
  const reads: (string | null)[] = [];
  const server = Bun.serve({
    unix: socket,
    async fetch(req) {
      const header = req.headers.get("X-CodePiper-Launch-ID");
      const url = new URL(req.url);
      if (url.pathname !== "/parallel" || url.search) return new Response(null, { status: 404 });
      if (req.method === "GET") {
        reads.push(header);
        return Response.json({ groups });
      }
      if (req.method !== "POST") return new Response(null, { status: 405 });
      const duplicate = header && starts.some((start) => start.header === header);
      starts.push({ header, body: await req.json() });
      if (duplicate)
        return Response.json(
          {
            error: `Launch already recorded. Check history with codepiper parallel show ${id}`,
            runId: id,
          },
          { status: 409 }
        );
      return Response.json({ group: header ? found : legacy, failures: [], dirtySource: false });
    },
  });
  try {
    const args = ["start", "-p", "codex", "-p", "opencode", "-d", dir, "--json"];
    const plain = await cli(...args);
    expect(JSON.parse(plain.out)).toEqual({ group: legacy, failures: [], dirtySource: false });
    const launch = await cli(...args, "--launch-id", launchId);
    expect(launch.code).toBe(0);
    expect(JSON.parse(launch.out)).toEqual({ group: found, failures: [], dirtySource: false });
    const body = { cwd: dir, providers };
    expect(starts).toEqual([
      { header: null, body },
      { header: launchId, body },
    ]);

    const all = await cli("list", "--json");
    expect(JSON.parse(all.out)).toEqual({ groups });
    const result = await cli("list", "--launch-id", launchId, "--json");
    expect(JSON.parse(result.out)).toEqual({ groups: [found] });
    const human = await cli("list", `--launch-id=${launchId}`);
    expect(human.out).toContain(id);
    expect(human.out).not.toContain("Legacy");
    const missing = await cli("list", "--launch-id", id);
    expect(missing.code).toBe(0);
    expect(missing.out).toContain("No retained run matches this launch ID");
    const empty = await cli("list", "--launch-id", id, "--json");
    expect(JSON.parse(empty.out)).toEqual({ groups: [] });
    expect(reads).toEqual([null, null, null, null, null]);
    expect(starts).toHaveLength(2);

    const duplicate = await cli(...args, "--launch-id", launchId);
    expect(duplicate.code).toBe(1);
    expect(duplicate.out).toBe("");
    expect(duplicate.err).toContain(`codepiper parallel show ${id}`);
    expect(starts).toHaveLength(3);
  } finally {
    await server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
