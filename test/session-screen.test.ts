import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

let home: string;
let screen: string;
const id = "abc123de-c000-4000-b000-982912345678";
const short = id.slice(0, 8);
const cli = resolve(import.meta.dir, "../packages/cli/src/main.ts");

beforeEach(async () => {
  home = await mkdtemp("/tmp/cp-screen.");
  screen = join(home, ".codepiper", "sessions", id, "output.log");
  await mkdir(dirname(screen), { recursive: true });
  await writeFile(screen, "older local frame\n");
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function start(...args: string[]) {
  const child = Bun.spawn([process.execPath, "--no-install", "--no-env-file", cli, ...args], {
    cwd: home,
    env: { HOME: home, PATH: "/usr/bin:/bin", CODEPIPER_SOCKET: join(home, "fixture.sock") },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  let output = "";
  const done = (async () => {
    for await (const bytes of child.stdout) output += new TextDecoder().decode(bytes);
  })();
  const errors = new Response(child.stderr).text();
  return {
    child,
    read: () => output,
    async until(text: string) {
      const deadline = performance.now() + 6000;
      while (!output.includes(text) && child.exitCode === null && performance.now() < deadline)
        await Bun.sleep(10);
      if (child.exitCode !== null && !output.includes(text)) throw new Error(await errors);
      expect(output).toContain(text);
    },
    async finish() {
      if (child.exitCode === null) child.kill("SIGTERM");
      const timeout = setTimeout(() => child.kill("SIGKILL"), 2000);
      try {
        await done;
        return { exit: await child.exited, error: await errors };
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}

test("tail follows a shrinking replacement and hides lines above the selected window", async () => {
  const watch = start("tail", short, "--lines", "1", "--follow");
  try {
    await watch.until("older local frame\n");
    await writeFile(`${screen}.new`, "off\nnew\n");
    await rename(`${screen}.new`, screen);
    await watch.until("new\n");
    expect(watch.read()).toBe("older local frame\nnew\n");
  } finally {
    expect(await watch.finish()).toEqual({ exit: 0, error: "" });
  }
}, 10000);

test("attach uses only the selected daemon and reports refused input without local echo", async () => {
  let current = "current frame\n";
  const inputs: string[] = [];
  const server = Bun.serve({
    unix: join(home, "fixture.sock"),
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/sessions") return Response.json({ sessions: [{ id, cwd: home }] });
      if (path === `/sessions/${id}`) return Response.json({ session: { id } });
      if (path === `/sessions/${id}/output`) return Response.json({ output: current });
      if (path === `/sessions/${id}/send`) {
        const { text, raw } = (await request.json()) as { text: string; raw?: boolean };
        if (raw) inputs.push(text);
        if (text === "denied")
          return Response.json({ error: "Input blocked by policy" }, { status: 403 });
        current = "fresh\n";
        return Response.json({ success: true });
      }
      return new Response(null, { status: 404 });
    },
  });
  const attach = start("attach", short);
  try {
    await attach.until(current);
    attach.child.stdin.write("unprinted");
    await attach.child.stdin.flush();
    await attach.until("fresh\n");
    attach.child.stdin.write("denied");
    await attach.child.stdin.flush();
    const until = performance.now() + 4000;
    while (attach.child.exitCode === null && performance.now() < until) await Bun.sleep(15);
    expect(attach.read()).toBe("current frame\nfresh\n");
    expect(inputs).toEqual(["unprinted", "denied"]);
  } finally {
    const result = await attach.finish();
    server.stop(true);
    expect(result.exit).toBe(1);
    expect(result.error).toContain("Input blocked by policy");
  }
}, 15000);

for (const provider of ["claude-code", "codex"]) {
  test(`attach leaves Ctrl+C to ${provider} and has its own way out`, async () => {
    const requests: unknown[] = [];
    const server = Bun.serve({
      unix: join(home, "fixture.sock"),
      async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/sessions") return Response.json({ sessions: [{ id, cwd: home }] });
        if (path === `/sessions/${id}`) return Response.json({ session: { id, provider } });
        if (path === `/sessions/${id}/output`) return Response.json({ output: "daemon screen" });
        requests.push([path.split("/").at(-1), await request.json()]);
        return Response.json({ success: true });
      },
    });
    const tmux = join(home, "tmux");
    await writeFile(
      tmux,
      `#!/bin/sh
printf '%s\\n' "$*" >> "$HOME/calls"
if [ "$1" = display-message ]; then echo 'on C-a'; else echo 'native screen'; read -r line; fi
`
    );
    await chmod(tmux, 0o700);
    let screen = "";
    const attach = Bun.spawn(
      [process.execPath, "--no-install", "--no-env-file", cli, "attach", short],
      {
        cwd: home,
        env: {
          HOME: home,
          PATH: `${home}:/usr/bin:/bin`,
          CODEPIPER_SOCKET: join(home, "fixture.sock"),
          TERM: "xterm-256color",
        },
        terminal: {
          cols: 100,
          rows: 30,
          data: (_, bytes) => {
            screen += new TextDecoder().decode(bytes);
          },
        },
      }
    );
    const until = async (done: () => boolean) => {
      const deadline = performance.now() + 6000;
      while (!done() && performance.now() < deadline) await Bun.sleep(10);
      expect(done()).toBe(true);
    };
    try {
      if (provider === "claude-code") {
        await until(() => screen.includes("native screen"));
        expect(screen).toContain("Press C-a, then d, to detach.");
        attach.terminal?.write("\r");
        expect(await attach.exited).toBe(0);
        expect(requests).toEqual([["resize", { cols: 100, rows: 29 }]]);
        expect(await Bun.file(join(home, "calls")).text()).toEndWith(
          `attach-session -t =codepiper-${id}\n`
        );
      } else {
        await until(() => screen.includes("daemon screen"));
        expect(screen).toContain("Press Ctrl+] to detach.");
        attach.terminal?.write("\x03");
        await until(() => requests.length > 0);
        attach.terminal?.write("last\x1d");
        expect(await attach.exited).toBe(0);
        // Codex input goes through the policies of the daemon, so never through tmux.
        expect(requests).toEqual([
          ["send", { text: "\x03", raw: true }],
          ["send", { text: "last", raw: true }],
        ]);
        expect(await Bun.file(join(home, "calls")).exists()).toBe(false);
      }
    } finally {
      attach.kill("SIGKILL");
      server.stop(true);
    }
  }, 15000);
}

test("the legacy cleanup script only lists matching panes", async () => {
  const tmux = join(home, "tmux");
  await writeFile(
    tmux,
    `#!/bin/sh
printf '%s\\n' "$1" >> "$HOME/calls"
[ "$1" = list-panes ] || exit 1
printf '%s\\n' 'unrelated %1 0' 'codepiper-live %2 0' 'codepiper-done %3 1'
`
  );
  await chmod(tmux, 0o700);
  const task = Bun.spawn(
    ["/bin/sh", resolve(import.meta.dir, "../scripts/utils/cleanup-zombie-sessions.sh")],
    {
      env: { HOME: home, PATH: `${home}:/usr/bin:/bin` },
      cwd: home,
      stdout: "pipe",
      stderr: "pipe",
    }
  );
  const output = await new Response(task.stdout).text();
  expect(await task.exited).toBe(0);
  expect(await Bun.file(join(home, "calls")).text()).toBe("list-panes\n");
  expect(output).toBe("codepiper-live %2 live\ncodepiper-done %3 exited\n");
});
