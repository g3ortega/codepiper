import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventBus } from "@codepiper/core";
import { handleHookEvent } from "../api/hooks";
import { Database } from "../db/db";

test("counts each reply of a subagent once, and reads only the session's own folder", async () => {
  const root = mkdtempSync(join(tmpdir(), "codepiper-subagent-"));
  const db = new Database(":memory:");
  try {
    await db.init();
    const id = crypto.randomUUID();
    const project = join(root, "project");
    const agents = join(project, id, "subagents");
    mkdirSync(agents, { recursive: true });
    db.createSession({ id, provider: "claude-code", cwd: root, status: "RUNNING" });
    db.updateSession(id, { transcriptPath: join(project, `${id}.jsonl`) });

    const messageText = "This reply belongs only in the subagent transcript.";
    const reply = (message: string, output: number) =>
      JSON.stringify({
        type: "assistant",
        isSidechain: true,
        timestamp: "2026-06-01T08:04:21.000Z",
        message: {
          id: message,
          model: "claude-haiku-4-5",
          content: [{ type: "text", text: messageText }],
          usage: { input_tokens: 10, output_tokens: output },
        },
      });
    const stops = async (path: string, lines: string[]) => {
      writeFileSync(path, lines.join("\n"));
      const data = {
        agent_id: "one",
        agent_transcript_path: path,
        last_assistant_message: messageText,
      };
      const body = JSON.stringify({ sessionId: id, event: "SubagentStop", data });
      const request = new Request("http://localhost/hooks/claude", { method: "POST", body });
      const response = await handleHookEvent(request, { db, eventBus: new EventBus() });
      expect(response.status).toBe(200);
      return db.db
        .query("SELECT COUNT(*) AS replies, SUM(total_tokens) AS tokens FROM usage_requests")
        .get();
    };

    const first = [reply("msg_a", 1), reply("msg_a", 5), "{broken", reply("msg_b", 2)];
    const file = join(agents, "agent-one.jsonl");
    expect(await stops(file, first)).toEqual({ replies: 2, tokens: 27 });
    expect(await stops(file, [...first, reply("msg_c", 3)])).toEqual({ replies: 3, tokens: 40 });
    expect(await stops(join(root, "other.jsonl"), [reply("msg_d", 9)])).toMatchObject({
      replies: 3,
    });
    expect(db.db.query("SELECT COUNT(*) AS n FROM token_usage").get()).toEqual({ n: 3 });
    const events = db.getEventsBySessionId(id);
    expect(events).toHaveLength(3);
    for (const event of events) expect(event.payload).not.toHaveProperty("last_assistant_message");
    expect(JSON.stringify(events)).not.toContain(messageText);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
