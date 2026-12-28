/**
 * Run from the repository root with bun --no-install --no-env-file scripts/tests/terminal-lifecycle-smoke.ts.
 * The default mode uses only local shell fixtures. --opencode-offline opts into a real macOS TUI.
 */
import { strict as assert } from "node:assert";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import type { SessionHandle } from "@codepiper/core";
import {
  fixtureTmux,
  installFixtureTmux,
  stopFixtureTmux,
  waitForFixtureExit,
} from "./fixture-tmux";
import { verifyParallel } from "./parallel-fixture";
import { verifyStartupRetention } from "./retention-fixture";

const root = realpathSync(mkdtempSync("/tmp/cp-tmux."));
const bin = join(root, "bin");
const socket = join(root, "daemon.sock");
const pidFile = join(root, ".codepiper", "daemon.pid");
const packageRoot = process.env.CODEPIPER_FIXTURE_PACKAGE ?? resolve(import.meta.dir, "../..");
const entrypoint = resolve(packageRoot, "packages/daemon/src/main.ts");
const providers = ["claude-code", "codex", "opencode"] as const;
const parallel = process.argv.includes("--parallel");
const retentionOnly = process.argv.includes("--retention");
const offlineOpenCode = process.argv.includes("--opencode-offline");
const env = {
  PATH: `${bin}:/usr/bin:/bin`,
  HOME: root,
  TMPDIR: root,
  TMUX_TMPDIR: root,
  TERM: "xterm-256color",
  SHELL: "/bin/sh",
  DO_NOT_TRACK: "1",
  CODEPIPER_DB_PATH: join(root, "sessions.db"),
  CODEPIPER_SOCKET: socket,
  CODEPIPER_UNIX_SOCK: socket,
  CODEPIPER_HTTP_PORT: "0",
  CODEPIPER_WS_PORT: "0",
};

function installOfflineOpenCode() {
  assert(process.platform === "darwin", "This optional check uses the macOS sandbox.");
  assert(existsSync("/usr/bin/sandbox-exec"), "The macOS sandbox is unavailable.");
  const executable = Bun.which("opencode");
  assert(executable, "Install the native OpenCode CLI first.");
  const copy = join(bin, "opencode-local");
  copyFileSync(realpathSync(executable), copy);
  chmodSync(copy, 0o700);
  // Use a disposable home and allow IP traffic only to the local standalone server.
  writeFileSync(
    join(bin, "opencode"),
    `#!/bin/sh
set -eu
[ "$#" = 1 ] && [ "$1" = --standalone ] && [ -t 0 ] && [ -t 1 ] || exit 2
exec /usr/bin/env -i HOME="${root}" TMPDIR="${root}/" XDG_CONFIG_HOME="${root}/config" \\
  XDG_DATA_HOME="${root}/data" XDG_STATE_HOME="${root}/state" XDG_CACHE_HOME="${root}/cache" \\
  SHELL=/bin/sh TERM=xterm-256color PATH=/usr/bin:/bin DO_NOT_TRACK=1 \\
  /usr/bin/sandbox-exec -p '(version 1)
    (allow default)
    (deny network-outbound (remote ip "*:*"))
    (allow network-outbound (remote ip "localhost:*"))
    (deny file-read* file-write* (subpath "/Users"))' "${copy}" "$@"
`,
    { mode: 0o700 }
  );
}

function installFixtures() {
  installFixtureTmux(root);
  if (offlineOpenCode) return installOfflineOpenCode();
  for (const provider of providers) {
    const name = provider === "claude-code" ? "claude" : provider;
    writeFileSync(
      join(bin, name),
      `#!/bin/sh
set -eu
[ -t 0 ] && [ -t 1 ] || exit 1
case "${provider}" in
  opencode) [ "$#" = 1 ] && [ "$1" = --standalone ] || exit 2 ;;
  claude-code) [ "$1" = --session-id ] && [ "$3" = --settings ] && [ -r "$4" ] || exit 2 ;;
  codex) [ "$#" = 0 ] || exit 2 ;;
esac
printf 'ready ${provider} %s\\n' "$$"
count=0
while IFS= read -r line; do
  count=$((count + 1))
  printf 'ack %s %s %s\\n' "$$" "$count" "$line"
done
`,
      { mode: 0o700 }
    );
  }
}

function livePanes(sessions: SessionHandle[]) {
  const result = fixtureTmux(
    root,
    "list-panes",
    "-a",
    "-F",
    "#{session_name} #{pane_pid} #{pane_dead} #{pane_id}"
  );
  assert.equal(result.exitCode, 0, "Failed to inspect private tmux panes");
  const panes = result.stdout.toString().trim().split("\n").sort();
  assert.deepEqual(
    panes.map((pane) => pane.replace(/ %\d+$/, "")),
    sessions.map(({ id, pid }) => `codepiper-${id} ${pid} 0`).sort()
  );
  return panes;
}

const interrupted = new AbortController();
const cancel = () => interrupted.abort(new Error("Smoke test interrupted"));

async function api<T>(path: string, method = "GET", body?: object): Promise<T> {
  interrupted.signal.throwIfAborted();
  const response = await fetch(`http://localhost${path}`, {
    unix: socket,
    method,
    keepalive: false,
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    headers: { "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  assert.equal(
    response.status,
    path === "/sessions" && method === "POST" ? 201 : 200,
    `${method} ${path} returned ${response.status}`
  );
  return response.json() as Promise<T>;
}

async function waitFor(label: string, check: () => boolean | Promise<boolean>) {
  const deadline = performance.now() + 10_000;
  do {
    interrupted.signal.throwIfAborted();
    if (await check()) return;
    await Bun.sleep(50);
  } while (performance.now() < deadline);
  throw new Error(`Timed out waiting for ${label}`);
}

function launch(retentionHours?: string) {
  return Bun.spawn(
    [process.execPath, "--no-install", "--no-env-file", entrypoint, "--socket", socket],
    {
      cwd: root,
      env:
        retentionHours === undefined ? env : { ...env, CODEPIPER_RETENTION_HOURS: retentionHours },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "inherit",
    }
  );
}

let daemon: ReturnType<typeof launch> | undefined;

async function startDaemon(retentionHours?: string) {
  interrupted.signal.throwIfAborted();
  const child = launch(retentionHours);
  daemon = child;
  await waitFor("daemon startup", () => {
    assert.equal(child.exitCode, null, "Daemon exited before becoming ready");
    return existsSync(pidFile) && Number(readFileSync(pidFile, "utf8")) === child.pid;
  });
  const health = await api<{ status: string; zombieSessionCount: number }>("/health");
  assert.equal(health.status, "ok");
  assert.equal(health.zombieSessionCount, 0);
}

async function crashDaemon() {
  const child = daemon;
  assert(child && child.exitCode === null && child.signalCode === null);
  assert.equal(Number(readFileSync(pidFile, "utf8")), child.pid);
  child.kill("SIGKILL");
  await child.exited;
  daemon = undefined;
  assert.equal(child.signalCode, "SIGKILL");
  assert.equal(Number(readFileSync(pidFile, "utf8")), child.pid, "Expected a stale daemon PID");
}

async function stopDaemon() {
  const child = daemon;
  if (!child) return;
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  const deadline = setTimeout(() => child.kill("SIGKILL"), 8000);
  try {
    assert.equal(await child.exited, 0, "Daemon did not stop cleanly");
    assert(!(existsSync(socket) || existsSync(pidFile)), "Daemon left its socket or PID file");
  } finally {
    clearTimeout(deadline);
    daemon = undefined;
  }
}

// Drain concurrent requests before teardown, including when one of them fails.
async function together<T>(jobs: Promise<T>[]) {
  const results = await Promise.allSettled(jobs);
  return results.map((result) => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
}

async function createSession(provider: (typeof providers)[number], index: number) {
  const cwd = join(root, `project ${index}`);
  mkdirSync(cwd);
  const { session } = await api<{ session: SessionHandle }>("/sessions", "POST", {
    provider,
    cwd,
    env: { PATH: bin },
  });
  assert.equal(session.provider, provider);
  assert.equal(session.cwd, cwd);
  assert(session.pid && session.pid > 0);
  if (offlineOpenCode) await expectOutput(session, "Ask anything");
  else await expectOutput(session, `ready ${provider} ${session.pid}`);
  return session;
}

async function expectOutput(session: SessionHandle, marker: string) {
  await waitFor(`${session.provider} terminal to print ${marker}`, async () => {
    const { output } = await api<{ output: string }>(`/sessions/${session.id}/output`);
    return output.includes(marker);
  });
}

async function exchange(session: SessionHandle, round: 1 | 2) {
  if (offlineOpenCode) {
    // Enter is never sent. The same unsent draft must survive daemon recovery.
    const text = round === 1 ? "checkpoint" : " kept";
    await api(`/sessions/${session.id}/send`, "POST", { text, newline: false });
    await expectOutput(session, round === 1 ? "checkpoint" : "checkpoint kept");
    return;
  }
  const text = `round-${round} ${session.id}`;
  await api(`/sessions/${session.id}/send`, "POST", { text, newline: true });
  // Echoed keystrokes alone cannot satisfy this. The same shell must advance its counter.
  await expectOutput(session, `ack ${session.pid} ${round} ${text}`);
}

async function assertSessions(expected: SessionHandle[], status: "RUNNING" | "STOPPED") {
  const { sessions } = await api<{ sessions: SessionHandle[] }>("/sessions");
  assert.equal(sessions.length, expected.length);
  for (const original of expected) {
    const found = sessions.find((s) => s.id === original.id);
    assert(found, `Missing ${original.provider} session`);
    assert.equal(found.status, status);
    assert.equal(found.provider, original.provider);
    assert.equal(found.cwd, original.cwd);
    if (status === "RUNNING") assert.equal(found.pid, original.pid);
  }
}

async function smoke() {
  installFixtures();
  await startDaemon();
  const { settings } = await api<{ settings: { preserveSessions: boolean } }>(
    "/settings/daemon",
    "PUT",
    {
      preserveSessions: true,
      forwardSshAuthSock: false,
    }
  );
  assert.equal(settings.preserveSessions, true);
  if (parallel) {
    await verifyParallel({
      packageRoot,
      root,
      env,
      socket,
      api,
      exchange,
      livePanes,
      startDaemon,
      crashDaemon,
      stopDaemon,
    });
    await stopDaemon();
    await waitForFixtureExit(root);
    return 4;
  }
  const sessions = offlineOpenCode
    ? [await createSession("opencode", 0)]
    : await together([...providers, ...providers].map(createSession));
  assert.equal(new Set(sessions.map((s) => s.pid)).size, sessions.length);
  const panes = livePanes(sessions);
  await together(sessions.map((session) => exchange(session, 1)));

  await stopDaemon();
  assert.deepEqual(livePanes(sessions), panes);
  await startDaemon();
  // Listing or getting sessions can adopt them on demand. Send first to check startup recovery.
  await together(sessions.map((session) => exchange(session, 2)));
  assert.deepEqual(livePanes(sessions), panes);
  await assertSessions(sessions, "RUNNING");

  await together(sessions.map(({ id }) => api(`/sessions/${id}/stop`, "POST")));
  await assertSessions(sessions, "STOPPED");
  await stopDaemon();
  await waitForFixtureExit(root);
  return sessions.length;
}

process.once("SIGINT", cancel);
process.once("SIGTERM", cancel);
let count = 0;
try {
  if (retentionOnly) {
    installFixtureTmux(root);
    await verifyStartupRetention(env.CODEPIPER_DB_PATH, async (hours) => {
      await startDaemon(hours);
      await stopDaemon();
    });
  } else {
    count = await smoke();
  }
} finally {
  try {
    await stopDaemon();
  } finally {
    await stopFixtureTmux(root);
    rmSync(root, { recursive: true, force: true });
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
}
if (retentionOnly) {
  console.log(
    "[retention] pass: 3 daemon starts, disabled and custom retention, active workflow history preserved"
  );
} else if (parallel) {
  console.log(
    "[parallel] pass: 4 isolated terminals, crash recovery and clean restart, frozen Git base, no auto-submit, native diff and ZIP, 4 single-worktree teardown cases, 0 panes left"
  );
} else if (offlineOpenCode) {
  console.log(
    "[opencode-offline] pass: standalone TUI, draft preserved, 1 restart, unchanged PID, no submit, 0 panes left"
  );
} else
  console.log(
    `[terminal-lifecycle] pass: ${count} sessions (${providers.join(", ")}), 1 restart, ${count} unchanged PIDs, ${count * 2} replies, ${count} stopped, 0 panes left`
  );
