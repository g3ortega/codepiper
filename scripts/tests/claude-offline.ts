/**
 * Checks CodePiper against the installed Claude CLI, without an account or a model.
 * A local server stands in for the model API and always asks to create one file.
 * Add --idle to wait another minute for the idle notification.
 *
 * bun --no-install --no-env-file scripts/tests/claude-offline.ts
 */
import { strict as assert } from "node:assert";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fixtureTmux, installFixtureTmux, stopFixtureTmux } from "./fixture-tmux";

const claude = Bun.which("claude");
assert(claude, "Install the Claude CLI first.");
const root = realpathSync(mkdtempSync("/tmp/cp-claude."));
const bin = installFixtureTmux(root);
symlinkSync(process.execPath, join(bin, "bun"));
const socket = join(root, "daemon.sock");
const work = join(root, "work");
const made = join(work, "made.txt");
const reason = "Example rule applied";
mkdirSync(work);

type Block = { type: string };
const model = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    if (new URL(request.url).pathname !== "/v1/messages") return new Response("{}");
    const body = await request.json();
    const last = body.messages.at(-1).content;
    const answered = Array.isArray(last) && last.some((b: Block) => b.type === "tool_result");
    const useTool = !answered && body.tools?.some((tool: { name: string }) => tool.name === "Bash");
    const [block, delta] = useTool
      ? [
          { type: "tool_use", id: `toolu_${crypto.randomUUID()}`, name: "Bash", input: {} },
          { type: "input_json_delta", partial_json: '{"command":"touch made.txt"}' },
        ]
      : [
          { type: "text", text: "" },
          { type: "text_delta", text: "Done." },
        ];
    const message = {
      id: `msg_${crypto.randomUUID()}`,
      type: "message",
      role: "assistant",
      model: body.model,
      content: [],
      usage: { input_tokens: 1, output_tokens: 1 },
    };
    const events = [
      { type: "message_start", message },
      { type: "content_block_start", index: 0, content_block: block },
      { type: "content_block_delta", index: 0, delta },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: useTool ? "tool_use" : "end_turn" },
        usage: { output_tokens: 1 },
      },
      { type: "message_stop" },
    ];
    return new Response(
      events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""),
      { headers: { "content-type": "text/event-stream" } }
    );
  },
});

const key = "local-stand-in-only";
writeFileSync(
  join(root, ".claude.json"),
  JSON.stringify({
    hasCompletedOnboarding: true,
    theme: "dark",
    customApiKeyResponses: { approved: [key], rejected: [] },
    projects: { [work]: { hasTrustDialogAccepted: true } },
  })
);
// The proxy address refuses connections, so nothing but the local server is reachable.
writeFileSync(
  join(bin, "claude"),
  `#!/bin/sh
export ANTHROPIC_BASE_URL=${model.url.origin} ANTHROPIC_API_KEY=${key} NO_PROXY=127.0.0.1
export HTTP_PROXY=http://127.0.0.1:9 HTTPS_PROXY=http://127.0.0.1:9 DISABLE_AUTOUPDATER=1
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
exec "${claude}" --permission-mode default "$@"
`,
  { mode: 0o700 }
);

const daemon = Bun.spawn(
  [
    process.execPath,
    "--no-env-file",
    resolve(import.meta.dir, "../../packages/daemon/src/main.ts"),
  ],
  {
    cwd: root,
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: root,
      TMPDIR: root,
      TMUX_TMPDIR: root,
      TERM: "xterm-256color",
      SHELL: "/bin/sh",
      DO_NOT_TRACK: "1",
      CODEPIPER_DB_PATH: join(root, "sessions.db"),
      CODEPIPER_SOCKET: socket,
      CODEPIPER_HTTP_PORT: "0",
      CODEPIPER_WS_PORT: "0",
    },
    stdout: "ignore",
    stderr: "inherit",
  }
);

async function api(path: string, method = "GET", body?: object) {
  const response = await fetch(`http://localhost${path}`, {
    unix: socket,
    method,
    headers: { "Content-Type": "application/json" },
    ...(body && { body: JSON.stringify(body) }),
  });
  assert(response.ok, `${method} ${path} returned ${response.status}`);
  return response.json();
}

async function waitFor(label: string, check: () => unknown, seconds = 20) {
  const deadline = performance.now() + seconds * 1000;
  while (performance.now() < deadline) {
    if (await Promise.resolve(check()).catch(() => false)) return console.log(`ok  ${label}`);
    await Bun.sleep(100);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

let id = "";
const screen = () => fixtureTmux(root, "capture-pane", "-p", "-t", `codepiper-${id}`).stdout;
const status = async () => (await api(`/sessions/${id}`)).session.status;
const alerts = async (): Promise<string[]> =>
  (await api(`/notifications?sessionId=${id}`)).notifications.map(
    (alert: { eventType: string }) => alert.eventType
  );

async function ask() {
  id = (await api("/sessions", "POST", { provider: "claude-code", cwd: work })).session.id;
  await waitFor("Claude is ready", () => screen().includes("❯"));
  await Bun.sleep(500);
  await api(`/sessions/${id}/send`, "POST", { text: "Make the file", newline: true });
}

const turnEnds = () =>
  waitFor("turn ends", async () => (await alerts()).includes("session.turn_completed"));

try {
  await waitFor("daemon answers", () => api("/health"));
  await api("/settings/daemon", "PUT", { notificationsEnabled: true });
  for (const action of ["deny", "allow"]) {
    const rule = { id: action, action, tool: "Bash", args: { command: "touch *" }, reason };
    const policy = { id: action, name: action, enabled: true, priority: 1, sessionId: null };
    await api("/policies", "POST", { ...policy, rules: [rule] });
    await ask();
    if (action === "deny")
      await waitFor("Claude shows the reason", () => screen().includes(reason));
    await turnEnds();
    assert.equal(existsSync(made), action === "allow", `The ${action} rule was not applied`);
    assert.deepEqual(await alerts(), ["session.turn_completed"]);
    await api(`/policies/${action}`, "DELETE");
    await api(`/sessions/${id}/stop`, "POST");
    rmSync(made, { force: true });
  }

  await ask();
  await waitFor("session needs permission", async () => (await status()) === "NEEDS_PERMISSION");
  assert.equal(existsSync(made), false);
  await api(`/sessions/${id}/keys`, "POST", { keys: ["1"] });
  await waitFor("answer clears the wait", async () => (await status()) === "RUNNING");
  await turnEnds();
  assert.equal(existsSync(made), true);
  if (process.argv.includes("--idle")) {
    await waitFor("session needs input", async () => (await status()) === "NEEDS_INPUT", 90);
    assert.deepEqual((await alerts()).sort(), [
      "session.permission_required",
      "session.turn_completed",
    ]);
  }
  await api(`/sessions/${id}/stop`, "POST");
  console.log("Claude follows CodePiper policies and reports when it waits.");
} catch (error) {
  if (id) console.error(screen().toString());
  throw error;
} finally {
  daemon.kill("SIGTERM");
  await daemon.exited;
  model.stop(true);
  await stopFixtureTmux(root);
  rmSync(root, { recursive: true, force: true });
}
