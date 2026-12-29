/**
 * Checks CodePiper against the installed Claude CLI, without an account or a model.
 * A local model server exercises tool decisions and returns a structured workflow result.
 * Add --idle to wait another minute for the idle notification.
 *
 * bun --no-install --no-env-file scripts/tests/claude-offline.ts
 */
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fixtureTmux, installFixtureTmux, stopFixtureTmux } from "./fixture-tmux";

const claude = Bun.which("claude");
assert(claude, "Install the Claude CLI first.");
const root = realpathSync(mkdtempSync("/tmp/cp-claude."));
const bin = installFixtureTmux(root);
const socket = join(root, "daemon.sock");
const work = join(root, "work");
const made = join(work, "made.txt");
const reason = "Example rule applied";
const workflowPrompt = "Return the local workflow receipt";
const slowPrompt = "Make the file slowly";
const failingPrompt = "Ask the server that refuses";
const receipt = { verdict: "accepted", files: 2 };
const workflowRequests: string[] = [];
mkdirSync(work);

type Block = { type: string };
const model = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    if (new URL(request.url).pathname !== "/v1/messages") return new Response("{}");
    const body = await request.json();
    // Claude can add a message of its own after the prompt or the tool result.
    const answered = body.messages.some(
      ({ content }: { content: unknown }) =>
        Array.isArray(content) && content.some((block: Block) => block.type === "tool_result")
    );
    const said = JSON.stringify(body.messages);
    if (said.includes(failingPrompt))
      return Response.json(
        { type: "error", error: { type: "invalid_request_error", message: "Refused here" } },
        { status: 400 }
      );
    // Claude also asks for a session title. That request has no tools.
    const isWorkflow = body.tools?.length > 0 && said.includes(workflowPrompt);
    if (isWorkflow) workflowRequests.push(body.model);
    const useTool =
      !(isWorkflow || answered) &&
      body.tools?.some((tool: { name: string }) => tool.name === "Bash");
    const [block, delta] = useTool
      ? [
          { type: "tool_use", id: `toolu_${crypto.randomUUID()}`, name: "Bash", input: {} },
          {
            type: "input_json_delta",
            partial_json: JSON.stringify({
              command: said.includes(slowPrompt) ? "sleep 6; touch made.txt" : "touch made.txt",
            }),
          },
        ]
      : [
          { type: "text", text: "" },
          { type: "text_delta", text: isWorkflow ? JSON.stringify(receipt) : "Done." },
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
      ANTHROPIC_API_KEY: key,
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

async function ask(text = "Make the file") {
  id = (await api("/sessions", "POST", { provider: "claude-code", cwd: work })).session.id;
  await waitFor("Claude is ready", () => screen().includes("❯"));
  await Bun.sleep(500);
  await api(`/sessions/${id}/send`, "POST", { text, newline: true });
}

const turnEnds = () =>
  waitFor("turn ends", async () => (await alerts()).includes("session.turn_completed"));

async function verifyWorkflow() {
  const step = {
    name: "review",
    type: "session",
    provider: "claude-code",
    model: "sonnet",
    effort: "high",
    cwd: work,
    prompt: workflowPrompt,
    wait: [{ type: "stop", timeout: 20000 }],
    extract: {
      verdict: { type: "jsonpath", path: "$.verdict", required: true },
      files: { type: "jsonpath", path: "$.files", required: true },
    },
  };
  await api("/workflows", "POST", {
    id: "review",
    name: "Local review",
    definition: {
      steps: [
        step,
        {
          name: "receipt",
          type: "log",
          // biome-ignore lint/suspicious/noTemplateCurlyInString: the workflow substitutes both fields
          message: "${steps.review.verdict} ${steps.review.files} files",
        },
      ],
    },
  });
  const { executionId } = await api("/workflows/review/execute", "POST", {});
  const detail = () => api(`/workflows/executions/${executionId}`);
  await waitFor(
    "workflow ended",
    async () => {
      const { execution, steps } = await detail();
      if (steps[0]?.sessionId) id = steps[0].sessionId;
      return ["failed", "completed"].includes(execution.status);
    },
    30
  );
  const { execution, steps } = await detail();
  assert.equal(execution.status, "completed", execution.error ?? steps[0]?.errorMessage);
  assert.deepEqual(steps[0]?.result, receipt);
  assert.deepEqual(steps[1]?.result, { message: "accepted 2 files" });
  const { session } = await api(`/sessions/${id}`);
  assert.equal(session.metadata.launch.model, "sonnet");
  assert.equal(session.metadata.launch.effort, "high");
  assert.equal(workflowRequests.length, 1, "expected exactly one workflow model request");
  assert.match(workflowRequests[0] ?? "", /sonnet/);
  await api(`/sessions/${id}/stop`, "POST");
  id = "";
  console.log(
    "Claude returned two fields from one workflow prompt and the next step received both."
  );
}

try {
  await waitFor("daemon answers", () => api("/health"));
  await api("/settings/daemon", "PUT", { notificationsEnabled: true });
  await verifyWorkflow();
  if (!process.argv.includes("--workflow-only")) {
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

    await ask(slowPrompt);
    await waitFor("session needs permission", async () => (await status()) === "NEEDS_PERMISSION");
    const next = { text: "1", newline: true };
    await assert.rejects(api(`/sessions/${id}/send`, "POST", next), /returned 409/);
    await waitFor("Claude shows its question", () => /❯ 1\. /.test(screen().toString()));
    await assert.rejects(api(`/sessions/${id}/send`, "POST", next), /returned 409/);
    assert.equal(await status(), "NEEDS_PERMISSION");
    // Claude ignores keys for a moment after the question opens.
    await Bun.sleep(600);
    await api(`/sessions/${id}/keys`, "POST", { keys: ["1"] });
    await waitFor("answer clears the wait", async () => (await status()) === "RUNNING");
    assert.equal(existsSync(made), false, "The wait ended only when the command did");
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

    await ask(failingPrompt);
    await waitFor("API error raises an alert", async () =>
      (await alerts()).includes("session.turn_failed")
    );
    await api(`/sessions/${id}/stop`, "POST");
    console.log("Claude follows CodePiper policies and reports when it waits.");
  }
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
