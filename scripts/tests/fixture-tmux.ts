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
      'if [ -e "$bin/inventory-offline" ]; then',
      '  case "$1" in list-sessions|list-panes|has-session) echo "tmux access unavailable" >&2; exit 1 ;; esac',
      "fi",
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
  // A client racing the last pane can lose its connection during shutdown.
  // Only a fresh client confirming an absent server counts as success.
  const until = performance.now() + 8_000;
  let last: string;
  let delay = 30;
  do {
    const result = fixtureTmux(home, "list-panes", "-a", "-F", "#{pane_id}");
    const message = result.stderr.toString().trim();
    if (result.exitCode === 1 && absent.test(message)) return;
    last =
      result.exitCode === 0
        ? `still running: ${result.stdout.toString().trim().slice(0, 128)}`
        : `exit ${result.exitCode}: ${message.slice(0, 180)}`;
    await Bun.sleep(delay);
    delay = Math.min(250, delay * 2);
  } while (performance.now() < until);
  throw new Error(
    `Cannot confirm the private tmux server exited (${last}). Check ${home} for cleanup.`
  );
}

export async function stopFixtureTmux(home: string) {
  if (!existsSync(join(home, "bin", "tmux.sock"))) return;
  fixtureTmux(home, "kill-server");
  await waitForFixtureExit(home);
}
