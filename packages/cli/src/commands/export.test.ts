import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runExportCommand } from "./export";

const id = "caaef280-c3f3-49f2-9c4c-db981b214dde";
let directory: string;
let socket: string;
let server: Bun.Server<undefined>;
let asked: string[];
let broken: boolean;
let halfway: () => Promise<unknown>;

async function* conversation() {
  yield "# Saved\n";
  await halfway();
  if (broken) throw new Error("gone");
  yield "The end\n";
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "cp-ex-"));
  socket = join(directory, "s");
  asked = [];
  broken = false;
  halfway = () => Bun.sleep(5);
  server = Bun.serve({
    unix: socket,
    error: () => new Response(null, { status: 500 }),
    fetch(request) {
      const { pathname, search } = new URL(request.url);
      if (pathname === "/sessions") return Response.json({ sessions: [{ id, cwd: "/work" }] });
      asked.push(pathname + search);
      return new Response(conversation());
    },
  });
});

afterEach(async () => {
  await server.stop(true);
  await rm(directory, { recursive: true, force: true });
});

test("saves a conversation that only its owner can read, and never replaces a file", async () => {
  const file = join(directory, "saved.json");
  const log = spyOn(console, "log").mockImplementation(() => {});
  const args = [id.slice(0, 8), "-s", socket, "--format", "json", "--output", file];
  try {
    await runExportCommand(args);
    expect(asked).toEqual([`/sessions/${id}/export?format=json`]);
    expect(await Bun.file(file).text()).toBe("# Saved\nThe end\n");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    await Bun.write(file, "mine");
    await expect(runExportCommand(args)).rejects.toThrow("EEXIST");
    expect(await Bun.file(file).text()).toBe("mine");
  } finally {
    log.mockRestore();
  }
});

test("an export that breaks off leaves no half file", async () => {
  broken = true;
  const file = join(directory, "saved.md");
  await expect(runExportCommand([id, "-s", socket, "-o", file])).rejects.toThrow();
  expect(await readdir(directory)).toEqual(["s"]);
});

test("Ctrl+C during an export leaves no half file", async () => {
  const file = join(directory, "saved.md");
  const ignore = () => {};
  process.on("SIGINT", ignore);
  halfway = async () => {
    while (
      !(await Bun.file(file)
        .text()
        .catch(() => ""))
    )
      await Bun.sleep(5);
    process.emit("SIGINT");
    await Bun.sleep(50);
  };
  try {
    await expect(runExportCommand([id, "-s", socket, "-o", file])).rejects.toThrow("stopped");
    expect(await readdir(directory)).toEqual(["s"]);
  } finally {
    process.off("SIGINT", ignore);
  }
});
