import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionHandle } from "@codepiper/core";

export async function verifyModels(options: {
  root: string;
  socket: string;
  fixtureCommand: (
    command: "start" | "model" | "send" | "keep" | "sessions" | "providers",
    ...args: string[]
  ) => Promise<{ exit: number; stderr: string; stdout: string }>;
  startDaemon: () => Promise<void>;
  stopDaemon: () => Promise<void>;
  livePanes: (sessions: SessionHandle[]) => string[];
  expectOutput: (session: SessionHandle, marker: string) => Promise<void>;
  api: <T>(path: string, method?: string, body?: object) => Promise<T>;
}) {
  const { api, root, socket, fixtureCommand, livePanes, expectOutput, startDaemon, stopDaemon } =
    options;
  const catalog = await fixtureCommand("providers", "--models", "codex", "--format", "json");
  assert.equal(catalog.exit, 0, catalog.stderr);
  assert.deepEqual(JSON.parse(catalog.stdout), [{ id: "fixture/codex-v1", efforts: ["medium"] }]);
  const sessions: SessionHandle[] = [];
  const requests = [
    { provider: "claude-code", model: "sonnet[1m]", effort: "high" },
    { provider: "codex", model: "fixture/codex-v1", effort: "medium" },
  ];
  for (const { provider, model, effort } of requests) {
    const result = await fixtureCommand(
      "start",
      "-p",
      provider,
      "--model",
      model,
      "--effort",
      effort
    );
    assert.equal(result.exit, 0, result.stderr);
    const id = Bun.stripANSI(result.stdout).match(/^\s*ID:\s*([a-f0-9-]+)\s*$/m)?.[1];
    assert(id);
    const { session } = await api<{ session: SessionHandle }>(`/sessions/${id}`);
    await expectOutput(session, `ready ${provider} ${session.pid}`);
    const name = provider === "codex" ? "codex" : "claude";
    const argv = readFileSync(join(root, `${name}.argv`), "utf8")
      .trimEnd()
      .split("\n");
    if (provider === "codex")
      assert.deepEqual(argv, ["--model", model, "-c", `model_reasoning_effort="${effort}"`]);
    else {
      assert.deepEqual(argv.slice(0, 3), ["--session-id", id, "--settings"]);
      assert.deepEqual(argv.slice(4), ["--model", model, "--effort", effort]);
    }
    sessions.push(session);
  }
  const [first] = sessions;
  assert(first);
  const keep = await fixtureCommand("keep", first.id.slice(0, 8));
  assert.equal(keep.exit, 0, keep.stderr);
  const before = livePanes(sessions);
  await stopDaemon();
  await startDaemon();
  assert.deepEqual(livePanes(sessions), before);
  const list = await fixtureCommand("sessions", "--kept", "--json");
  assert.equal(list.exit, 0, list.stderr);
  const retained = JSON.parse(list.stdout);
  assert.equal(retained.length, 1);
  assert.equal(retained[0].id, first.id);
  assert.equal(retained[0].kept, true);
  for (const session of sessions) {
    const choice = requests.find((r) => r.provider === session.provider);
    assert(choice);
    const { model, effort, provider } = choice;
    const url = `/sessions/${session.id}/model`;
    const draft = await fixtureCommand("send", session.id, "--draft", "draft");
    assert.equal(draft.exit, 0, draft.stderr);
    assert.deepEqual(await api(url), {
      provider,
      launch: { model, effort },
      model: "unknown",
      source: "unknown",
      supportsModelSwitch: false,
    });
    const result = await fixtureCommand("model", session.id.slice(0, 8));
    assert.equal(result.exit, 0, result.stderr);
    assert(result.stdout.includes(model));
    assert.match(result.stdout, /Last transcript model: unknown/);
    const reply = await fetch(`http://localhost${url}`, {
      unix: socket,
      method: "PUT",
      body: JSON.stringify({ model: "other" }),
    });
    assert.equal(reply.status, 409);
    assert.match(await reply.text(), /\/model/);
    const send = await fixtureCommand("send", session.id, "_end");
    assert.equal(send.exit, 0, send.stderr);
    await expectOutput(session, `ack ${session.pid} 1 draft_end`);
    await api(`/sessions/${session.id}/stop`, "POST");
  }
  const release = await fixtureCommand("keep", first.id, "--off");
  assert.equal(release.exit, 0, release.stderr);
  assert.deepEqual(await api("/sessions?kept=1"), { sessions: [] });
}
