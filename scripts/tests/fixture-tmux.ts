import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const absent = /no server running|No such file or directory|Connection refused/;

// Every client, including startup reconciliation, must use only this fixture's socket.
export function installFixtureTmux(home: string): string {
  const tmux = Bun.which("tmux");
  if (!tmux) throw new Error("Install tmux before running this smoke test.");
  const bin = join(home, "bin");
  mkdirSync(bin);
  symlinkSync(realpathSync(tmux), join(bin, "real-tmux"));
  writeFileSync(
    join(bin, "tmux"),
    [
      "#!/bin/sh",
      `bin=\${0%/*}`,
      'exec "$bin/real-tmux" -f /dev/null -S "$bin/tmux.sock" "$@"',
      "",
    ].join("\n"),
    { mode: 0o700 }
  );
  return bin;
}

export function fixtureTmux(home: string, ...args: string[]) {
  const bin = join(home, "bin");
  return Bun.spawnSync([join(bin, "real-tmux"), "-S", join(bin, "tmux.sock"), ...args], {
    cwd: home,
    env: { HOME: home, PATH: "/usr/bin:/bin", TMUX_TMPDIR: home },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 5000,
  });
}

export async function waitForFixtureExit(home: string) {
  // The last pane can exit while list-panes is connecting. Require a later, unambiguous answer.
  const until = performance.now() + 2500;
  do {
    const result = fixtureTmux(home, "list-panes", "-a");
    const message = result.stderr.toString();
    if (result.exitCode === 1 && absent.test(message)) return;
    if (result.exitCode !== 0 && !message.includes("server exited unexpectedly")) break;
    await Bun.sleep(30);
  } while (performance.now() < until);
  throw new Error(`Cannot confirm the private tmux server exited. Check ${home} for cleanup.`);
}

export async function stopFixtureTmux(home: string) {
  if (!existsSync(join(home, "bin", "tmux.sock"))) return;
  fixtureTmux(home, "kill-server");
  await waitForFixtureExit(home);
}
