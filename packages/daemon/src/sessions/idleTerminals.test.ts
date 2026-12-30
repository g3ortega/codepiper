import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { EventBus } from "@codepiper/core";
import {
  handleGetSession,
  handleHealth,
  handleListSessions,
  type RouteContext,
} from "../api/routes";
import type { WebSocketManager } from "../api/ws";
import { Database } from "../db/db";
import { SessionManager } from "./sessionManager";

const ids = ["a", "b", "c"];
const seconds = () => Math.floor(Date.now() / 1000);
let calls: string[];
let panes: Record<string, { dead?: number; activity: number }>;
let hung: boolean;
let frames: string[];
let screen: string;
let db: Database;
let home: string;
let priorHome: string | undefined;
let manager: SessionManager;
let restore: () => void;

const target = (id: string) => `=codepiper-${id}:.%${ids.indexOf(id)}`;

function reply(command: string[]) {
  const [name] = command;
  if (name === "list-panes" && command.includes("-a"))
    return Object.entries(panes)
      .map(([id, pane]) => `${target(id)} ${pane.dead ? 1 : 0} ${pane.activity} 80 24`)
      .join("\n");
  if (name === "list-panes")
    return `%${ids.findIndex((id) => command.includes(`=codepiper-${id}:`))} 1\n`;
  if (name !== "capture-pane") return "";
  const marker = command.at(-1)?.split(":")[0];
  const dead = panes[ids.find((id) => command.includes(target(id))) ?? ""]?.dead;
  return `${screen}\n${marker}:0:0:1:${dead ? 1 : 0}:${dead ?? ""}\n`;
}

async function eventually(check: () => boolean, ms = 3000) {
  const end = performance.now() + ms;
  while (!check() && performance.now() < end) await Bun.sleep(5);
  expect(check()).toBe(true);
}

beforeEach(async () => {
  calls = [];
  frames = [];
  hung = false;
  screen = "ready";
  panes = Object.fromEntries(ids.map((id) => [id, { activity: seconds() - 60 }]));
  const spy = spyOn(Bun, "spawn").mockImplementation(
    new Proxy(Bun.spawn, {
      apply(target, receiver, args) {
        const [tmux, ...command] = args[0];
        if (tmux !== "tmux") return Reflect.apply(target, receiver, args);
        calls.push(command[0]);
        return {
          exited: Promise.resolve(0),
          signalCode: hung ? "SIGKILL" : null,
          stdout: new Response(reply(command)).body,
          stderr: new Response("").body,
        };
      },
    })
  );
  restore = () => spy.mockRestore();
  home = fs.mkdtempSync(path.join(os.tmpdir(), "codepiper-idle-"));
  priorHome = process.env.HOME;
  process.env.HOME = home;
  db = new Database(":memory:");
  await db.init();
  manager = new SessionManager(db, new EventBus());
  manager.setWebSocketManager({
    broadcastPtyData: (id: string, data: string) => frames.push(`${id} ${data.trim()}`),
    broadcastSessionChange: () => {},
    clearPtySequence: () => {},
  } as unknown as WebSocketManager);
  for (const id of ids) {
    db.createSession({ id, provider: "claude-code", cwd: home, status: "RUNNING" });
    await manager.adoptSession(id);
  }
});

afterEach(async () => {
  await manager.detachAll();
  restore();
  process.env.HOME = priorHome;
  db.close();
  fs.rmSync(home, { recursive: true, force: true });
});

test("terminals that nobody watches share one tmux process a second", async () => {
  // Each terminal is read once after its adoption.
  await eventually(() => frames.length === ids.length);
  await Bun.sleep(50);
  calls.length = 0;
  await Bun.sleep(2500);
  expect(new Set(calls)).toEqual(new Set(["list-panes"]));
  expect(calls.length).toBeLessThanOrEqual(3);

  screen = "new output";
  panes.b = { activity: seconds() + 1 };
  await eventually(() => frames.includes("b new output"));
  expect(frames).not.toContain("a new output");
  const log = `${home}/.codepiper/sessions/b/output.log`;
  await eventually(() => fs.readFileSync(log, "utf8") === "new output\n");
});

test("a watched terminal gets its screen at once and keeps its speed until the last reader leaves", async () => {
  await eventually(() => frames.length === ids.length);
  const before = frames.length;
  const first = manager.watchTerminal("a");
  await eventually(() => frames.length === before + 1, 200);
  const second = manager.watchTerminal("a");
  await eventually(() => frames.length === before + 2, 200);
  first();
  first();
  screen = "typed";
  await eventually(() => frames.includes("a typed"), 700);
  // A key after a short quiet moment shows just as fast.
  for (const quiet of [300, 400, 500]) {
    await Bun.sleep(quiet);
    screen = `after ${quiet}`;
    await eventually(() => frames.includes(`a after ${quiet}`), 400);
  }
  second();
  await Bun.sleep(50);
  calls.length = 0;
  await Bun.sleep(800);
  expect(calls).not.toContain("capture-pane");
  // The screen tells when a permission question was answered.
  manager.updateSessionStatus("a", "NEEDS_PERMISSION");
  await eventually(() => calls.includes("capture-pane"), 200);
});

test("an idle terminal reports its exit, and a hung tmux reports nothing", async () => {
  expect(manager.tmuxUnavailable).toBe(false);
  hung = true;
  panes = {};
  const release = manager.watchTerminal("b");
  await Bun.sleep(1200);
  expect(ids.map((id) => db.getSession(id)?.status)).toEqual(["RUNNING", "RUNNING", "RUNNING"]);
  release();
  const request = new Request("http://localhost");
  const ctx = { db, sessionManager: manager } as unknown as RouteContext;
  for (const reply of await Promise.all([
    handleHealth(request, ctx),
    handleListSessions(request, ctx),
    handleGetSession(request, ctx, "b"),
  ]))
    expect(await reply.json()).toMatchObject({ tmuxUnavailable: true });
  hung = false;
  panes = { a: { dead: 3, activity: 0 }, b: { activity: 0 } };
  await eventually(() => db.getSession("a")?.status === "CRASHED", 1500);
  await eventually(() => db.getSession("c")?.status === "CRASHED", 1500);
  expect(db.getSession("b")?.status).toBe("RUNNING");
  await eventually(() => !manager.tmuxUnavailable, 1500);
});
