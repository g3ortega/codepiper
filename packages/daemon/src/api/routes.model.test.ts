import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "../db/db";
import { handleBundledModels, handleGetModel, handleSwitchModel } from "./modelRoutes";
import { handleCreateSession, type RouteContext } from "./routes";

const id = "fixture";
const req = new Request(`http://localhost/sessions/${id}/model`);

describe("session model", () => {
  let db: Database;
  const getSession = () => undefined;
  beforeEach(async () => {
    db = new Database(":memory:");
    await db.init();
  });
  afterEach(() => db.close());

  test("reports only a valid transcript model, separately from the requested settings", async () => {
    const launch = { model: "sonnet", effort: "high" };
    db.createSession({
      id,
      provider: "claude-code",
      cwd: "/tmp",
      status: "STOPPED",
      metadata: { launch: { ...launch, args: ["private"] }, currentModel: "legacy" },
    });
    const read = async () =>
      (await handleGetModel(req, { db, sessionManager: { getSession } }, id)).json();
    const base = { provider: "claude-code", supportsModelSwitch: false, launch };
    expect(await read()).toEqual({ ...base, model: "unknown", source: "unknown" });
    const timestamp = new Date("2026-06-01T08:04:21.000Z");
    const assistant = {
      sessionId: id,
      type: "assistant",
      source: "transcript" as const,
      timestamp,
    };
    for (const model of ["second", "first", "first", "first"]) {
      db.insertEvent({ ...assistant, payload: { message: { model } } });
    }
    db.insertEvent({ ...assistant, payload: { message: { model: "second" } } });
    db.insertEvent({
      ...assistant,
      timestamp: new Date(1),
      payload: { message: { model: "backfilled" } },
    });
    db.insertEvent({ ...assistant, type: "user", payload: { message: { model: "other" } } });
    db.insertEvent({ ...assistant, source: "pty", payload: { message: { model: "other" } } });
    db.insertEvent({ ...assistant, payload: { message: { model: "<synthetic>" } } });
    db.insertEvent({ ...assistant, payload: { message: { model: "unknown" } } });
    db.db
      .query(
        "INSERT INTO events(session_id, ts, source, type, payload_json) VALUES(?,1,'transcript','assistant','malformed')"
      )
      .run(id);
    expect(await read()).toEqual({
      ...base,
      model: "second",
      source: "transcript",
      observedAt: timestamp.toISOString(),
      eventId: 5,
      previous: [
        { eventId: 4, model: "first", observedAt: timestamp.toISOString() },
        { eventId: 1, model: "second", observedAt: timestamp.toISOString() },
        { eventId: 6, model: "backfilled", observedAt: new Date(1).toISOString() },
      ],
    });
    for (let index = 0; index < 15; index++) {
      db.insertEvent({ ...assistant, payload: { message: { model: `model-${index}` } } });
    }
    expect((await read()).previous.map((row: { model: string }) => row.model)).toEqual([
      "model-13",
      "model-12",
      "model-11",
      "model-10",
      "model-9",
    ]);
    for (const level of ["high", "max"])
      db.insertEvent({
        ...assistant,
        source: "hook",
        type: "Stop",
        payload: { effort: { level } },
      });
    expect((await read()).effort).toBe("max");
  });

  test("no model lookup or switch for unknown sessions", async () => {
    const context = { db, sessionManager: { getSession } };
    expect((await handleGetModel(req, context, id)).status).toBe(404);
    expect((await handleSwitchModel(req, context, id)).status).toBe(404);
  });

  for (const provider of ["codex", "claude-code", "opencode"]) {
    test(`${provider} points to the native picker without sending input`, async () => {
      db.createSession({ id, provider, cwd: "/tmp", status: "RUNNING" });
      const res = await handleSwitchModel(
        new Request(req.url, { method: "PUT", body: "{}" }),
        { db, sessionManager: { getSession } },
        id
      );
      expect(res.status).toBe(409);
      const data = await res.json();
      expect(data.supportsModelSwitch).toBe(false);
      expect(data.error).toContain(provider === "opencode" ? "/models " : "/model ");
    });
  }
});

describe("installed Codex catalog", () => {
  let root: string;
  const originalPath = process.env.PATH;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "codepiper-catalog-fixture-")));
    process.env.PATH = root;
    process.env.CODEPIPER_CATALOG_TEST = "private";
  });
  afterEach(() => {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    delete process.env.CODEPIPER_CATALOG_TEST;
    rmSync(root, { recursive: true, force: true });
  });
  function install(script: string) {
    writeFileSync(join(root, "codex"), `#!/bin/sh\nset -eu\n${script}\n`, { mode: 0o700 });
  }
  test("coalesces concurrent lookups, strips non-picker data and cleans the isolated home", async () => {
    const models = [
      {
        slug: "older",
        visibility: "list",
        priority: 2,
        supported_reasoning_levels: [],
        upgrade: { model: "example", migration_markdown: "private" },
      },
      {
        slug: "example",
        visibility: "list",
        priority: 1,
        default_reasoning_level: "high",
        supported_reasoning_levels: [{ effort: "high" }, { effort: "invalid" }],
        base_instructions: "private",
      },
      { slug: "internal", visibility: "hide" },
      { slug: "--help", visibility: "list" },
    ];
    install(`[ "$*" = "debug models --bundled" ]
[ "$HOME" = "$CODEX_HOME" ] && [ "$PWD" = "$HOME" ] || exit 1
[ -z "\${CODEPIPER_CATALOG_TEST-}" ]
printf '%s\\n' "$HOME" >> "$PATH/runs"
printf '%s\\n' '${JSON.stringify({ models })}'`);
    const results = await Promise.all([handleBundledModels(), handleBundledModels()]);
    for (const response of results) {
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({
        models: [
          { id: "example", efforts: ["high"], defaultEffort: "high" },
          { id: "older", efforts: [], replacedBy: "example" },
        ],
      });
    }
    expect((await handleBundledModels()).status).toBe(200);
    const homes = readFileSync(join(root, "runs"), "utf8").trim().split("\n");
    expect(homes).toHaveLength(1);
    const [home] = homes;
    if (!home) throw new Error("Missing catalog home");
    expect(existsSync(home)).toBe(false);
  });
  test("a replaced CLI invalidates its catalog and a failed lookup is retried after a pause", async () => {
    const data = (slug: string) =>
      JSON.stringify({ models: [{ slug, visibility: "list", supported_reasoning_levels: [] }] });
    install(`echo '${data("first")}'`);
    expect((await (await handleBundledModels()).json()).models[0].id).toBe("first");
    install(`echo '${data("replacement")}'`);
    expect((await (await handleBundledModels()).json()).models[0].id).toBe("replacement");
    install(`[ -e "$PATH/ready" ] || exit 1
echo '${data("recovered")}'`);
    expect((await handleBundledModels()).status).toBe(503);
    writeFileSync(join(root, "ready"), "");
    expect((await handleBundledModels()).status).toBe(503);
    const later = performance.now() + 6000;
    const clock = spyOn(performance, "now").mockReturnValue(later);
    try {
      expect((await (await handleBundledModels()).json()).models[0].id).toBe("recovered");
    } finally {
      clock.mockRestore();
    }
  });

  test("single launch checks known pairs only and shares its probe with the picker", async () => {
    const model = "fixture";
    const list = JSON.stringify({
      models: [
        { slug: model, visibility: "list", supported_reasoning_levels: [{ effort: "low" }] },
      ],
    });
    install(`printf x >> "$PATH/runs"
echo '${list}'`);
    const createSession = mock(async () => ({ id: "started" }));
    const ctx = { sessionManager: { createSession } } as unknown as RouteContext;
    const launch = (choice: object) =>
      handleCreateSession(
        new Request("http://localhost/sessions", {
          method: "POST",
          body: JSON.stringify({ provider: "codex", cwd: root, ...choice }),
        }),
        ctx
      );
    for (const choice of [
      {},
      { model },
      { effort: "high" },
      { provider: "claude-code", model: "sonnet", effort: "high" },
    ]) {
      expect((await launch(choice)).status).toBe(201);
    }
    expect(existsSync(join(root, "runs"))).toBe(false);
    createSession.mockClear();
    const [invalid, picker] = await Promise.all([
      launch({ model, effort: "high" }),
      handleBundledModels(),
    ]);
    expect(picker.status).toBe(200);
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error).toContain("low");
    for (const choice of [{}, { model }, { model: "custom" }])
      expect((await launch({ ...choice, effort: "persistent" })).status).toBe(400);
    expect(createSession).not.toHaveBeenCalled();
    expect((await launch({ model, effort: "low" })).status).toBe(201);
    expect((await launch({ model: "custom", effort: "high" })).status).toBe(201);
    expect(readFileSync(join(root, "runs"), "utf8")).toBe("x");
    install("exit 1");
    expect((await launch({ model, effort: "high" })).status).toBe(201);
    expect(createSession).toHaveBeenCalledTimes(3);
  });

  test("unavailable, invalid and excessive output fail without exposing diagnostics", async () => {
    for (const command of [
      null,
      "echo private >&2; exit 1",
      "echo private",
      "echo '{\"models\":[]}'",
      "exec /usr/bin/head -c 5000000 /dev/zero",
    ]) {
      if (command) install(command);
      const response = await handleBundledModels();
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain("private");
    }
  });
});
