/**
 * Run from the repository root with bun --no-install --no-env-file scripts/tests/terminal-lifecycle-smoke.ts.
 * The default mode uses only local shell fixtures. The offline flags opt into native macOS TUIs.
 */
import { Database } from "bun:sqlite";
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
import { verifyModels } from "./model-fixture";
import { verifyParallel } from "./parallel-fixture";
import { verifyStartupRetention } from "./retention-fixture";

const root = realpathSync(mkdtempSync("/tmp/cp-tmux."));
const bin = join(root, "bin");
const socket = join(root, "daemon.sock");
const pidFile = join(root, ".codepiper", "daemon.pid");
const packageRoot = process.env.CODEPIPER_FIXTURE_PACKAGE ?? resolve(import.meta.dir, "../..");
const entrypoint = resolve(packageRoot, "packages/daemon/src/main.ts");
const launchId = crypto.randomUUID();
const providers = ["claude-code", "codex", "opencode"] as const;
const load = process.argv.includes("--load");
const parallel = process.argv.includes("--parallel");
const models = process.argv.includes("--models");
const retentionOnly = process.argv.includes("--retention");
const offlineProvider = process.argv.includes("--codex-offline")
  ? "codex"
  : process.argv.includes("--opencode-offline")
    ? "opencode"
    : undefined;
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

function installOfflineProvider(provider: "opencode" | "codex") {
  assert(process.platform === "darwin", "This optional check uses the macOS sandbox.");
  assert(existsSync("/usr/bin/sandbox-exec"), "The macOS sandbox is unavailable.");
  const executable = Bun.which(provider);
  assert(executable, `Install the standalone ${provider} executable first.`);
  const copy = join(bin, `${provider}-local`);
  copyFileSync(realpathSync(executable), copy);
  chmodSync(copy, 0o700);
  mkdirSync(join(root, "tmp"));
  const codex = provider === "codex";
  if (codex) {
    mkdirSync(join(root, ".codex"));
    writeFileSync(
      join(root, ".codex/config.toml"),
      `model = "fixture-codex"
model_provider = "fixture"
check_for_update_on_startup = false

[model_providers.fixture]
name = "Offline fixture"
base_url = "http://127.0.0.1:1/v1"
wire_api = "responses"

[projects."${root}/project 0"]
trust_level = "trusted"
`
    );
  }
  // OpenCode needs its own loopback server. Codex runs with all outbound IP traffic blocked.
  writeFileSync(
    join(bin, provider),
    `#!/bin/sh
set -eu
${codex ? '[ "$#" = 0 ]' : '[ "$#" = 1 ] && [ "$1" = --standalone ]'} && [ -t 0 ] && [ -t 1 ] || exit 2
exec /usr/bin/env -i HOME="${root}" TMPDIR="${root}/tmp/" CODEX_HOME="${root}/.codex" \\
  XDG_CONFIG_HOME="${root}/config" XDG_DATA_HOME="${root}/data" XDG_STATE_HOME="${root}/state" XDG_CACHE_HOME="${root}/cache" \\
  SHELL=/bin/sh TERM=xterm-256color PATH=/usr/bin:/bin DO_NOT_TRACK=1 \\
  /usr/bin/sandbox-exec -p '(version 1)
    (allow default)
    (deny network-outbound (remote ip "*:*"))
    ${codex ? "" : '(allow network-outbound (remote ip "localhost:*"))'}
    (deny file-read* file-write* (subpath "/Users"))' "${copy}" ${codex ? "--no-daemon" : '"$@"'}
`,
    { mode: 0o700 }
  );
}

function installFixtures() {
  installFixtureTmux(root);
  if (offlineProvider) return installOfflineProvider(offlineProvider);
  for (const provider of providers) {
    const name = provider === "claude-code" ? "claude" : provider;
    writeFileSync(
      join(bin, name),
      `#!/bin/sh
set -eu
${
  models && provider === "codex"
    ? `if [ "$*" = "debug models --bundled" ]; then
  echo '{"models":[{"slug":"fixture/codex-v1","visibility":"list","supported_reasoning_levels":[{"effort":"medium"}]}]}'
  exit 0
fi`
    : ""
}
[ -t 0 ] && [ -t 1 ] || exit 1
case "${provider}" in
  opencode) [ "$#" = 1 ] && [ "$1" = --standalone ] || exit 2 ;;
  claude-code) [ "$1" = --session-id ] && [ "$3" = --settings ] && [ -r "$4" ] || exit 2 ;;
  codex) ${models ? ":" : '[ "$#" = 0 ] || exit 2'} ;;
esac
${models ? `printf '%s\\n' "$@" > "$HOME/${name}.argv"` : ""}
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
  const deadline = performance.now() + 30_000;
  do {
    interrupted.signal.throwIfAborted();
    if (await check()) return;
    await Bun.sleep(50);
  } while (performance.now() < deadline);
  throw new Error(`Timed out waiting for ${label}`);
}

function launch(retentionHours?: string) {
  return Bun.spawn([process.execPath, "--no-install", "--no-env-file", entrypoint, "-s", socket], {
    cwd: root,
    env: {
      ...env,
      CODEPIPER_SOCKET: join(root, "unselected.sock"),
      ...(retentionHours !== undefined && { CODEPIPER_RETENTION_HOURS: retentionHours }),
    },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "inherit",
  });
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

async function fixtureCommand(
  command: "start" | "sessions" | "send" | "model" | "keep" | "providers",
  ...args: string[]
) {
  interrupted.signal.throwIfAborted();
  const cli = resolve(packageRoot, "bin/codepiper");
  const child = Bun.spawn(
    [process.execPath, "--no-install", "--no-env-file", cli, command, "--socket", socket, ...args],
    { env, cwd: root, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 15_000 }
  );
  return Promise.allKeyed({
    exit: child.exited,
    stdout: new Response(child.stdout).text(),
    stderr: new Response(child.stderr).text(),
  });
}

function startWithReference(cwd: string) {
  return fixtureCommand("start", "-p", "claude-code", "--dir", cwd, "--launch-id", launchId);
}

async function createReferencedSession(cwd: string) {
  const { exit, stdout, stderr } = await startWithReference(cwd);
  assert.equal(exit, 0, stderr);
  const id = Bun.stripANSI(stdout).match(/^\s*ID:\s*([a-f0-9-]+)\s*$/m)?.[1];
  assert(id, "The CLI did not print the created session ID");
  assert.notEqual(id, launchId);
  const result = await api<{ session: SessionHandle }>(`/sessions/${id}`);
  assert.equal(result.session.id, id);
  return result;
}

async function verifyReference(session: SessionHandle) {
  const found = await fixtureCommand("sessions", "--launch-id", launchId, "--json");
  assert.equal(found.exit, 0, found.stderr);
  assert.deepEqual(JSON.parse(found.stdout), {
    launch: { launchId, state: "registered", sessionId: session.id },
  });
  const duplicate = await startWithReference(session.cwd);
  assert.equal(duplicate.exit, 1, "Expected the repeated CLI launch to fail");
  assert.match(duplicate.stderr, /already recorded/i);
  assert(duplicate.stderr.includes(`codepiper sessions --launch-id ${launchId}`));
  assert.doesNotMatch(duplicate.stdout, /Session created successfully/);
}

async function createSession(provider: (typeof providers)[number], index: number) {
  const cwd = join(root, `project ${index}`);
  mkdirSync(cwd);
  const { session } =
    provider === "claude-code" && index === 0
      ? await createReferencedSession(cwd)
      : await api<{ session: SessionHandle }>("/sessions", "POST", {
          provider,
          cwd,
          env: { PATH: bin },
        });
  assert.equal(session.provider, provider);
  assert.equal(session.cwd, cwd);
  assert(session.pid && session.pid > 0);
  if (offlineProvider)
    await expectOutput(session, provider === "codex" ? "fixture-codex" : "Ask anything");
  else await expectOutput(session, `ready ${provider} ${session.pid}`);
  return session;
}

async function expectOutput(session: SessionHandle, marker: string) {
  await waitFor(`${session.provider} terminal to print ${marker}`, async () => {
    const { output } = await api<{ output: string }>(`/sessions/${session.id}/output`);
    return output.includes(marker);
  });
}

async function verifyLiteralInput(session: SessionHandle) {
  const send = (...args: string[]) => fixtureCommand("send", session.id, ...args);
  const typo = await send("private-prompt", "--no-newlin=private-value");
  assert.equal(typo.exit, 1);
  assert.match(typo.stderr, /Unknown option/);
  assert.doesNotMatch(typo.stdout + typo.stderr, /private-prompt|private-value/);

  const multiline = await send("--draft", "private-prompt\nsecond line");
  assert.equal(multiline.exit, 1);
  assert.doesNotMatch(multiline.stdout + multiline.stderr, /private-prompt|second line/);
  const draft = await send("--draft", "--", "-π café");
  assert.equal(draft.exit, 0, draft.stderr);
  assert.match(draft.stdout, /without pressing Enter/);
  assert.doesNotMatch(draft.stdout, /café/);
  const more = await send("--no-newline", "--", " --help", "--newline");
  assert.equal(more.exit, 0, more.stderr);
  const submit = await send(":done");
  assert.equal(submit.exit, 0, submit.stderr);

  // An early Enter would advance the shell counter and separate the suffix from the draft.
  const prefix = `ack ${session.pid} `;
  const expected = `${prefix}1 -π café --help --newline:done`;
  await expectOutput(session, expected);
  const { output } = await api<{ output: string }>(`/sessions/${session.id}/output`);
  const replies = Bun.stripANSI(output)
    .split(/\r?\n/)
    .filter((line) => line.startsWith(prefix));
  assert.deepEqual(replies, [expected]);
}

async function answerPrompt(session: SessionHandle, round: 2 | 3) {
  const reply = await fetch(`http://localhost/sessions/${session.id}/send`, {
    unix: socket,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "must stay unsent", newline: true }),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(reply.status, 409);
  const body = (await reply.json()) as { textDelivered?: boolean };
  assert.equal(body.textDelivered, false);
  await api(`/sessions/${session.id}/keys`, "POST", { keys: ["y", "enter"] });
  await expectOutput(session, `ack ${session.pid} ${round} y`);
}

async function exchange(session: SessionHandle, round: 1 | 2 | 3) {
  if (offlineProvider) {
    // Enter is never sent. The same unsent draft must survive daemon recovery.
    if (round === 1) {
      const draft = await fixtureCommand("send", session.id, "--draft", "checkpoint");
      assert.equal(draft.exit, 0, draft.stderr);
    } else {
      await api(`/sessions/${session.id}/send`, "POST", { text: " kept", newline: false });
    }
    await expectOutput(session, round === 1 ? "checkpoint" : "checkpoint kept");
    return;
  }
  const text = `round-${round} ${session.id}`;
  await api(`/sessions/${session.id}/send`, "POST", { text, newline: true });
  // Echoed keystrokes alone cannot satisfy this. The same shell must advance its counter.
  await expectOutput(session, `ack ${session.pid} ${round} ${text}`);
}

function seedWaitingSessions(sessions: SessionHandle[]) {
  const waiting = new Map<string, SessionHandle["status"]>();
  if (offlineProvider) return waiting;
  const [first, second] = sessions.filter((session) => session.provider === "claude-code");
  assert(first && second);
  waiting.set(first.id, "NEEDS_PERMISSION");
  waiting.set(second.id, "NEEDS_INPUT");
  // Reproduce the persisted effect of both hook notifications while the daemon is down.
  const db = new Database(env.CODEPIPER_DB_PATH, { create: false });
  try {
    const update = db.query("UPDATE sessions SET status = ? WHERE id = ?");
    for (const [id, status] of waiting) assert.equal(update.run(status, id).changes, 1);
  } finally {
    db.close();
  }
  return waiting;
}

async function assertSessions(
  expected: SessionHandle[],
  status: "RUNNING" | "STOPPED",
  waiting?: ReadonlyMap<string, SessionHandle["status"]>
) {
  const { sessions } = await api<{ sessions: SessionHandle[] }>("/sessions");
  assert.equal(sessions.length, expected.length);
  for (const original of expected) {
    const found = sessions.find((s) => s.id === original.id);
    assert(found, `Missing ${original.provider} session`);
    assert.equal(found.status, waiting?.get(original.id) ?? status);
    assert.equal(found.createdAt, original.createdAt);
    assert.equal(found.provider, original.provider);
    assert.equal(found.cwd, original.cwd);
    if (status === "RUNNING") assert.equal(found.pid, original.pid);
  }
}

async function verifyInventoryOutage(
  sessions: SessionHandle[],
  waiting: ReadonlyMap<string, SessionHandle["status"]>
) {
  const panes = livePanes(sessions);
  const blocked = join(bin, "inventory-offline");
  await stopDaemon();
  writeFileSync(blocked, "");
  await startDaemon();
  const health = await api<{ tmuxUnavailable?: boolean; zombieSessionCount: number }>("/health");
  assert.equal(health.tmuxUnavailable, true);
  assert.equal(health.zombieSessionCount, 0);
  const list = await api<{ tmuxUnavailable?: boolean; sessions: SessionHandle[] }>("/sessions");
  assert.equal(list.tmuxUnavailable, true);
  assert.equal(list.sessions.length, sessions.length);
  for (const session of list.sessions)
    assert.equal(session.status, waiting.get(session.id) ?? "RUNNING");
  const first = sessions[0];
  assert(first);
  const path = `/sessions/${first.id}`;
  const detail = await api<{ tmuxUnavailable?: boolean; session: SessionHandle }>(path);
  assert.equal(detail.tmuxUnavailable, true);
  assert.equal(detail.session.status, "NEEDS_PERMISSION");
  assert.deepEqual(livePanes(sessions), panes);

  rmSync(blocked);
  const [resumed, live] = await Promise.all([
    api<{ tmuxUnavailable?: boolean; sessions: SessionHandle[] }>("/sessions"),
    api<{ tmuxUnavailable?: boolean; session: SessionHandle }>(path),
  ]);
  assert(!(resumed.tmuxUnavailable || live.tmuxUnavailable));
  assert.equal(live.session.pid, first.pid);
  await together(
    sessions.map((session) =>
      waiting.get(session.id) === "NEEDS_PERMISSION"
        ? answerPrompt(session, 3)
        : exchange(session, 3)
    )
  );
  await assertSessions(sessions, "RUNNING", waiting);
  assert.deepEqual(livePanes(sessions), panes);
  console.log(
    "[inventory-outage] pass: unknown tmux state, concurrent list and detail recovery, same processes and waiting states"
  );
}

async function loadSessions() {
  installFixtures();
  await startDaemon();
  for (const input of [
    { provider: "codex", cwd: "relative" },
    { provider: "unknown", cwd: root },
    { provider: "opencode", cwd: root, args: ["--unsupported"] },
  ]) {
    const response = await fetch("http://localhost/sessions", {
      unix: socket,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 400);
    assert.equal(typeof ((await response.json()) as { error?: unknown }).error, "string");
  }
  assert.deepEqual((await api<{ sessions: SessionHandle[] }>("/sessions")).sessions, []);
  const sessions = await together(
    Array.from({ length: 12 }, (_, index) =>
      createSession(providers[index % 3] ?? "claude-code", index + 1)
    )
  );
  const before = livePanes(sessions);
  await together(
    sessions.map(async (session) => {
      const path = `/sessions/${session.id}`;
      await together(
        Array.from({ length: 8 }, (_, i) =>
          api(`${path}/send`, "POST", { text: `message-${i}`, newline: true })
        )
      );
      await waitFor("eight complete answers in the right pane", async () => {
        const { output } = await api<{ output: string }>(`${path}/output`);
        const replies = Array.from(output.matchAll(/ack (\d+) (\d+) message-(\d+)/g));
        if (replies.length !== 8) return false;
        assert.deepEqual(
          replies.map((m) => Number(m[1])),
          Array(8).fill(session.pid)
        );
        assert.deepEqual(
          replies.map((m) => Number(m[2])),
          [1, 2, 3, 4, 5, 6, 7, 8]
        );
        assert.deepEqual(replies.map((m) => Number(m[3])).sort(), [0, 1, 2, 3, 4, 5, 6, 7]);
        return true;
      });
    })
  );
  assert.deepEqual(livePanes(sessions), before);
  await together(sessions.map(({ id }) => api(`/sessions/${id}/stop`, "POST")));
  await assertSessions(sessions, "STOPPED");
  await stopDaemon();
  await waitForFixtureExit(root);
}

async function smoke() {
  installFixtures();
  const checkSeparateDatabase = !(parallel || models || offlineProvider);
  const other = "codepiper-other-database";
  if (checkSeparateDatabase) {
    const created = fixtureTmux(root, "new-session", "-d", "-s", other, "sleep 90");
    assert.equal(created.exitCode, 0);
  }
  await startDaemon();
  if (checkSeparateDatabase) {
    assert.equal(
      fixtureTmux(root, "has-session", "-t", `=${other}`).exitCode,
      0,
      "Startup closed an unregistered terminal"
    );
    assert.equal(fixtureTmux(root, "kill-session", "-t", `=${other}`).exitCode, 0);
    await waitForFixtureExit(root);
  }
  const { settings } = await api<{ settings: { preserveSessions: boolean } }>(
    "/settings/daemon",
    "PUT",
    {
      preserveSessions: true,
      forwardSshAuthSock: false,
    }
  );
  assert.equal(settings.preserveSessions, true);
  if (models) {
    await verifyModels({
      root,
      socket,
      api,
      fixtureCommand,
      livePanes,
      expectOutput,
      stopDaemon,
      startDaemon,
    });
    await stopDaemon();
    await waitForFixtureExit(root);
    return 2;
  }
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
  const sessions = offlineProvider
    ? [await createSession(offlineProvider, 0)]
    : await together([...providers, ...providers].map(createSession));
  assert.equal(new Set(sessions.map((s) => s.pid)).size, sessions.length);
  const panes = livePanes(sessions);
  const receiver = !offlineProvider && sessions.find((session) => session.provider === "codex");
  if (!offlineProvider) assert(receiver);
  await together(
    sessions.map((session) =>
      session === receiver ? verifyLiteralInput(session) : exchange(session, 1)
    )
  );

  await stopDaemon();
  assert.deepEqual(livePanes(sessions), panes);
  const waiting = seedWaitingSessions(sessions);
  await startDaemon();
  assert.deepEqual(livePanes(sessions), panes);
  // Listing or getting sessions can adopt them on demand. Send first to check startup recovery.
  await together(
    sessions.map((session) =>
      waiting.get(session.id) === "NEEDS_PERMISSION"
        ? answerPrompt(session, 2)
        : exchange(session, 2)
    )
  );
  assert.deepEqual(livePanes(sessions), panes);
  await assertSessions(sessions, "RUNNING", waiting);
  if (!offlineProvider) {
    await verifyInventoryOutage(sessions, waiting);
    const first = sessions[0];
    assert(first && waiting.get(first.id) === "NEEDS_PERMISSION");
    await verifyReference(first);
    assert.deepEqual(livePanes(sessions), panes);
    await assertSessions(sessions, "RUNNING", waiting);
  }

  await together(sessions.map(({ id }) => api(`/sessions/${id}/stop`, "POST")));
  await assertSessions(sessions, "STOPPED");
  await stopDaemon();
  await waitForFixtureExit(root);
  return sessions.length;
}

async function verifyBusyPorts() {
  const blocker = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    reusePort: false,
    fetch: () => new Response("fixture"),
  });
  try {
    const port = String(blocker.port);
    for (const listener of ["WebSocket", "HTTP"] as const) {
      const child = Bun.spawnSync([process.execPath, "--no-install", "--no-env-file", entrypoint], {
        cwd: root,
        env: {
          ...env,
          NODE_ENV: "development",
          CODEPIPER_RETENTION_HOURS: "24",
          [listener === "HTTP" ? "CODEPIPER_HTTP_PORT" : "CODEPIPER_WS_PORT"]: port,
        },
        timeout: 12_000,
      });
      assert.equal(child.exitCode, 1);
      const error = child.stderr.toString();
      assert.ok(error.includes(`${listener} port ${port} is already in use`));
      assert.ok(error.includes(listener === "HTTP" ? "--port" : "CODEPIPER_WS_PORT"));
      assert.doesNotMatch(error, /\b(?:kill|pkill)\b/i);
      assert.equal(existsSync(socket), false);
      assert.equal(existsSync(pidFile), false);
      const db = new Database(env.CODEPIPER_DB_PATH, { readonly: true });
      try {
        assert.deepEqual(
          db
            .query(`SELECT (SELECT count(*) FROM sessions) AS sessions,
              (SELECT count(*) FROM events) AS events,
              (SELECT count(session_id) FROM workflow_steps) AS links`)
            .get(),
          { sessions: 3, events: 3, links: 3 },
          listener
        );
      } finally {
        db.close();
      }
    }
  } finally {
    await blocker.stop(true);
  }
}

function verifyInterruptedCleanup() {
  const db = new Database(env.CODEPIPER_DB_PATH);
  try {
    db.run(`CREATE TRIGGER prevent_expiry BEFORE DELETE ON sessions
      BEGIN SELECT RAISE(ABORT, 'fixture cleanup interrupted'); END`);
    const child = Bun.spawnSync([process.execPath, "--no-install", "--no-env-file", entrypoint], {
      cwd: root,
      env: { ...env, CODEPIPER_RETENTION_HOURS: "24" },
      timeout: 12_000,
    });
    assert.equal(child.exitCode, 1);
    assert.match(child.stderr.toString(), /fixture cleanup interrupted/);
    assert.equal(existsSync(socket), false);
    assert.equal(existsSync(pidFile), false);
    assert.deepEqual(db.query("SELECT count(*) AS n FROM sessions").get(), { n: 3 });
  } finally {
    db.run("DROP TRIGGER IF EXISTS prevent_expiry");
    db.close();
  }
}

function verifyPreview(hours?: string) {
  const cli = resolve(packageRoot, "bin/codepiper");
  const before = readFileSync(env.CODEPIPER_DB_PATH);
  function run(script: string, args: string[]) {
    return Bun.spawnSync([process.execPath, "--no-install", "--no-env-file", script, ...args], {
      cwd: root,
      env: { ...env, ...(hours !== undefined && { CODEPIPER_RETENTION_HOURS: hours }) },
      timeout: 5_000,
    });
  }
  if (hours === undefined) {
    for (const result of [run(cli, ["daemon", "statsu"]), run(entrypoint, ["--dry-run"])]) {
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr.toString(), /Unknown daemon command or option/);
    }
  }
  const result = run(cli, ["retention", "--json"]);
  assert.equal(result.exitCode, 0);
  const report = JSON.parse(result.stdout.toString());
  const removed = hours === "24" ? 1 : 0;
  assert.equal(report.retentionHours, Number(hours ?? 0));
  assert.equal(report.totalSessions, 3);
  assert.equal(report.protectedByWorkflow, removed ? 2 : 0);
  assert.deepEqual(report.wouldRemove, {
    sessions: removed,
    events: removed,
    singleLaunches: 0,
    parallelSlots: 0,
  });
  assert.equal(existsSync(socket), false);
  assert.equal(existsSync(pidFile), false);
  assert.ok(before.equals(readFileSync(env.CODEPIPER_DB_PATH)), "Preview changed the database");
}

process.once("SIGINT", cancel);
process.once("SIGTERM", cancel);
let count = 0;
try {
  if (offlineProvider) {
    assert.equal(process.argv.slice(2).length, 1, "Use one offline check at a time.");
  }
  if (load) {
    await loadSessions();
  } else if (retentionOnly) {
    installFixtureTmux(root);
    await verifyStartupRetention(env.CODEPIPER_DB_PATH, async (hours) => {
      if (hours === "24") {
        await verifyBusyPorts();
        verifyInterruptedCleanup();
      }
      verifyPreview(hours);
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
if (load) {
  console.log(
    "[load] pass: 3 rejected launches, 12 isolated panes, 96 concurrent submissions, all answers distinct, no panes left"
  );
} else if (retentionOnly) {
  console.log(
    "[retention] pass: 4 daemon starts, history kept by default, disabled and custom cutoffs, active workflow history preserved, all previews matched, both busy ports kept history, interrupted cleanup rolled back"
  );
} else if (models) {
  console.log(
    "[models] pass: bundled catalog, Claude and Codex argv, kept history and settings after restart, rejected switch, unsent draft preserved, 0 panes left"
  );
} else if (parallel) {
  console.log(
    "[parallel] pass: 4 isolated terminals, crash recovery and clean restart, frozen Git base, no auto-submit, native diff and ZIP, 4 single-worktree teardown cases, 0 panes left"
  );
} else if (offlineProvider) {
  console.log(
    `[${offlineProvider}-offline] pass: standalone TUI, draft preserved, 1 restart, unchanged PID, no submit, 0 panes left`
  );
} else {
  console.log(
    "[literal-input] pass: CLI rejected a typo and the shell acknowledged one Unicode draft with literal flags and its suffix"
  );
  console.log(
    "[single-reference] pass: CLI lookup and duplicate rejection after two restarts, original panes and waiting states preserved"
  );
  console.log(
    `[terminal-lifecycle] pass: ${count} sessions (${providers.join(", ")}), 2 restarts, ${count} unchanged PIDs, two waiting states preserved, ${count * 3} replies, ${count} stopped, 0 panes left`
  );
}
