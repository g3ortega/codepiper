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
import {
  fixtureTmux,
  installFixtureTmux,
  stopFixtureTmux,
  waitForFixtureExit,
} from "./fixture-tmux";

const claude = Bun.which("claude");
assert(claude, "Install the Claude CLI first.");
const root = realpathSync(mkdtempSync("/tmp/cp-claude."));
const bin = installFixtureTmux(root);
const socket = join(root, "daemon.sock");
const work = join(root, "work");
const made = join(work, "made.txt");
const reason = "Example rule applied";
const workflowPrompt = "Return the local workflow receipt";
const filePrompt = "Make the file";
const slowPrompt = `${filePrompt} slowly`;
const failingPrompt = "Ask the server that refuses";
const longPrompt = "Think for a while";
const delegatePrompt = "Ask a subagent";
const backgroundPrompt = `${delegatePrompt} in the background`;
const numberedPrompt = "1. Say hello first";
const subagentPrompt = "Answer the main conversation";
const subagentTokens = 1000;
const receipt = { verdict: "accepted", files: 2 };
const workflowRequests: string[] = [];
let lastModel = "";
let lastRequest = "";
let subagentAsked = false;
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
    if (body.tools?.length > 0) {
      lastModel = body.model;
      lastRequest = said;
      const last = body.messages.findLastIndex((m: { role: string }) => m.role === "assistant");
      if (JSON.stringify(body.messages.slice(last + 1)).includes(longPrompt)) await Bun.sleep(5000);
    }
    if (isWorkflow) workflowRequests.push(body.model);
    const delegates = said.includes(delegatePrompt);
    const inBackground = said.includes(backgroundPrompt);
    // The main turn must end while the question of its subagent is open.
    if (answered && inBackground && !subagentAsked) {
      for (let i = 0; i < 100 && !asks(); i++) await Bun.sleep(100);
      subagentAsked = true;
    }
    const [name, input] = delegates
      ? [
          "Agent",
          {
            description: "Answer",
            prompt: inBackground ? filePrompt : subagentPrompt,
            subagent_type: "general-purpose",
            run_in_background: inBackground,
          },
        ]
      : ["Bash", { command: `${said.includes(slowPrompt) ? "sleep 6; " : ""}touch made.txt` }];
    const useTool =
      !answered &&
      (delegates || said.includes(filePrompt)) &&
      body.tools?.some((tool: { name: string }) => tool.name === name);
    const [block, delta] = useTool
      ? [
          { type: "tool_use", id: `toolu_${crypto.randomUUID()}`, name, input: {} },
          { type: "input_json_delta", partial_json: JSON.stringify(input) },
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
        usage: {
          output_tokens: !delegates && said.includes(subagentPrompt) ? subagentTokens : 1,
        },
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
case "$1" in stop | agents) exec "${claude}" "$@" ;; esac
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
const asks = () => /❯ 1\. /.test(screen().toString().split(numberedPrompt).at(-1) ?? "");
const session = async () => (await api(`/sessions/${id}`)).session;
const status = async () => (await session()).status;
const shows = (state: string, seconds?: number) =>
  waitFor(`shows ${state}`, async () => (await session()).activity?.state === state, seconds);
const alerts = async (): Promise<string[]> =>
  (await api(`/notifications?sessionId=${id}`)).notifications.map(
    (alert: { eventType: string }) => alert.eventType
  );

const send = (text: string) => api(`/sessions/${id}/send`, "POST", { text, newline: true });
const press = (key: string) => api(`/sessions/${id}/keys`, "POST", { keys: [key] });
const reopen = (body: object) => api(`/sessions/${id}/resume`, "POST", body);

async function atPrompt() {
  await shows("ready");
  await waitFor("Claude is ready", () => screen().includes("❯"));
  await Bun.sleep(500);
}

async function start(choice?: object) {
  const launch = { provider: "claude-code", cwd: work, ...choice };
  id = (await api("/sessions", "POST", launch)).session.id;
  await atPrompt();
}

async function ask(text = filePrompt) {
  await start();
  await send(text);
}

const completedTurns = async () =>
  (await alerts()).filter((event) => event === "session.turn_completed").length;
const turnEnds = (previous = 0) =>
  waitFor("turn ends", async () => (await completedTurns()) > previous);

const reportsEffort = () =>
  waitFor("reports the effort", async () => (await session()).observed?.effort === "medium");

/** One conversation through three terminals. Each one must use the model it should. */
async function verifyResume() {
  await start({ model: "opus", effort: "medium" });
  // Nothing was said yet, so there is no conversation to reopen.
  await reopen({ restart: true });
  await atPrompt();
  // A person types this in the terminal, without CodePiper.
  fixtureTmux(root, "send-keys", "-t", `codepiper-${id}`, "-l", longPrompt);
  await Bun.sleep(300);
  fixtureTmux(root, "send-keys", "-t", `codepiper-${id}`, "Enter");
  await shows("working", 4);
  await assert.rejects(reopen({ restart: true }), /returned 409/);
  await press("escape");
  await shows("ready", 3);
  // Claude puts the text back in its prompt.
  await waitFor("Claude is ready", () => !screen().includes("esc to interrupt"));
  await press("enter");
  await shows("working", 3);
  await shows("ready");
  assert.match(lastModel, /opus/);
  assert.match((await session()).observed.model, /opus/);
  await reportsEffort();

  await reopen({ restart: true, model: "sonnet" });
  await atPrompt();
  // The same session ID still has alerts from the previous process.
  const beforeHello = await completedTurns();
  await send("Say hello");
  await waitFor("restart changes the model", () => /sonnet/.test(lastModel));
  await turnEnds(beforeHello);
  await api(`/sessions/${id}/stop`, "POST");
  assert.equal((await session()).activity, undefined);
  await waitForFixtureExit(root);

  lastModel = "";
  await reopen({});
  await atPrompt();
  assert.match(screen().toString(), new RegExp(longPrompt), "The conversation was not reopened");
  const beforeReply = await completedTurns();
  await send("Say hello again");
  await waitFor("resume keeps the model", () => /sonnet/.test(lastModel));
  await turnEnds(beforeReply);
  await reportsEffort();
  await api(`/sessions/${id}/stop`, "POST");
}

/** The field shows only the end of a long message, and a named conversation changes its edge. */
async function verifySmallPane() {
  await start();
  const say = async (text: string) => {
    const previous = await completedTurns();
    await send(text);
    await waitFor(`${text.length} characters arrive`, () => lastRequest.includes(text));
    await turnEnds(previous);
  };
  const message = (length: number) =>
    "Explain the last row of this table. ".repeat(30).slice(0, length);
  for (const [cols, rows] of [
    [45, 20],
    [45, 7],
  ]) {
    await api(`/sessions/${id}/resize`, "POST", { cols, rows });
    await Bun.sleep(500);
    for (const length of [30, 250, 600]) await say(message(length).trim());
    if (rows === 20) {
      await send("/rename a rather long name for this conversation");
      await waitFor("Claude shows the name", () => / ─$/m.test(screen().toString()));
    }
  }
  await send("/model");
  await waitFor("Claude shows its models", () => screen().includes("▔▔▔"));
  await assert.rejects(send("Fix the last row"), /returned 409/);
  await press("escape");
  await api(`/sessions/${id}/stop`, "POST");
}

/** Claude moves a conversation between processes of its own, and CodePiper must follow it. */
async function verifyMoves() {
  await ask(numberedPrompt);
  await turnEnds();
  const conversation = async () => (await session()).metadata.providerSession.id;
  const first = await conversation();
  await press("left");
  await waitFor("Claude shows its list", () => screen().includes("moved to the background"));
  await press("enter");
  await waitFor("Claude shows the conversation again", () => screen().includes("⏺ Done."));
  await waitFor("CodePiper follows it", async () => (await conversation()) !== first);
  // The earlier prompt starts like the choices of a question, and is still on the screen.
  await send(filePrompt);
  await shows("waiting");
  await waitFor("Claude shows its question", asks);
  await assert.rejects(send("2"), /returned 409/);
  await Bun.sleep(600);
  await press("escape");
  await shows("ready");
  const jobs = () => {
    const env = { HOME: root, TMPDIR: root, PATH: `${bin}:/usr/bin:/bin` };
    return Bun.spawnSync(["claude", "agents", "--json"], { cwd: work, env }).stdout.toString();
  };
  const moved = await conversation();
  assert(jobs().includes(moved), "Claude does not list its background job");
  await api(`/sessions/${id}/stop`, "POST");
  assert(!jobs().includes(moved), "The background job outlived Stop");
  await reopen({});
  const reopened = () => waitFor("reopens it", () => screen().includes(filePrompt));
  await reopened();
  const providerSessionId = await conversation();
  await api(`/sessions/${id}/stop`, "POST");

  await start({ providerResume: { mode: "fork", providerSessionId } });
  await reopened();
  // Claude saves a fork with its first prompt, so this one is made again.
  await reopen({ restart: true });
  await atPrompt();
  await reopened();
  await api(`/sessions/${id}/stop`, "POST");
}

async function verifySubagents() {
  await ask(delegatePrompt);
  await waitFor("counts the tokens of a subagent", async () => {
    const { outputTokens } = await api("/analytics/overview?range=today");
    return outputTokens >= subagentTokens;
  });
  await shows("ready");
  await api(`/sessions/${id}/stop`, "POST");

  await ask(backgroundPrompt);
  await turnEnds();
  assert.equal((await session()).activity.state, "waiting");
  await Bun.sleep(600);
  await press("1");
  await waitFor("the subagent goes on", () => existsSync(made));
  await shows("ready");
  await api(`/sessions/${id}/stop`, "POST");
}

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
  const { metadata } = await session();
  assert.equal(metadata.launch.model, "sonnet");
  assert.equal(metadata.launch.effort, "high");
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

    await ask();
    await shows("waiting");
    assert.equal((await api("/sessions?status=waiting")).sessions[0]?.id, id);
    await waitFor("Claude shows its question", asks);
    await Bun.sleep(600);
    await press("escape");
    await shows("ready");
    assert.equal(await status(), "RUNNING");
    assert.equal(existsSync(made), false);
    await api(`/sessions/${id}/stop`, "POST");

    const checkIdle = process.argv.includes("--idle");
    await ask(slowPrompt);
    await waitFor("session needs permission", async () => (await status()) === "NEEDS_PERMISSION");
    const next = { text: "1", newline: true };
    await assert.rejects(api(`/sessions/${id}/send`, "POST", next), /returned 409/);
    await waitFor("Claude shows its question", asks);
    await assert.rejects(api(`/sessions/${id}/send`, "POST", next), /returned 409/);
    assert.equal(await status(), "NEEDS_PERMISSION");
    await shows("waiting");
    // Claude ignores keys for a moment after the question opens.
    await Bun.sleep(600);
    if (checkIdle) {
      // Claude can skip the delayed notification if we answer right away.
      await waitFor("permission alert arrives before the answer", async () =>
        (await alerts()).includes("session.permission_required")
      );
      assert.equal(await status(), "NEEDS_PERMISSION");
    }
    await press("1");
    await waitFor("answer clears the wait", async () => (await status()) === "RUNNING");
    await shows("working");
    assert.equal(existsSync(made), false, "The wait ended only when the command did");
    await turnEnds();
    await shows("ready");
    assert.equal(existsSync(made), true);
    if (checkIdle) {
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
    await shows("failed");
    await api(`/sessions/${id}/stop`, "POST");
    await verifyResume();
    await verifySmallPane();
    await verifyMoves();
    await verifySubagents();
    const { notifications } = await api("/notifications");
    assert(!notifications.some((alert: { eventType: string }) => /crash/.test(alert.eventType)));
    console.log("Claude follows CodePiper policies, reports what it does and keeps its model.");
  }
} catch (error) {
  if (id) console.error(screen().toString());
  throw error;
} finally {
  daemon.kill("SIGTERM");
  await daemon.exited;
  // Conversations that Claude moved to its background go on without CodePiper.
  Bun.spawnSync([claude, "daemon", "stop", "--any"], { env: { HOME: root, TMPDIR: root } });
  model.stop(true);
  await stopFixtureTmux(root);
  rmSync(root, { recursive: true, force: true });
}
