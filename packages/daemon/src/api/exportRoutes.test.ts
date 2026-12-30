import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "../db/db";
import { handleExportSession } from "./exportRoutes";

let db: Database;

beforeEach(async () => {
  db = new Database();
  await db.init();
  for (const provider of ["claude-code", "codex"])
    db.createSession({ id: `saved-${provider}`, provider, cwd: "/project", status: "STOPPED" });
});

afterEach(() => db.close());

function add(type: string, payload: Record<string, unknown>) {
  const timestamp = new Date("2026-01-02T03:04:05Z");
  return db.insertEvent({
    sessionId: "saved-claude-code",
    source: "transcript",
    type,
    payload,
    timestamp,
  });
}

function read(format: string, id = "saved-claude-code") {
  return handleExportSession(new Request(`http://localhost/?format=${format}`), { db }, id);
}

test("Markdown has the words and tool steps, with fences that their content cannot close", async () => {
  add("user", { message: { content: "Fix\u001b[2J it" } });
  add("assistant", {
    message: {
      content: [
        { type: "thinking", thinking: "private" },
        { type: "text", text: "Yes" },
      ],
    },
  });
  add("assistant", {
    message: {
      content: [{ type: "tool_use", id: "a", name: "Bash", input: { command: "cat x.md" } }],
    },
  });
  add("user", {
    message: { content: [{ type: "tool_result", tool_use_id: "a", content: "```\ncode\n```" }] },
  });
  add("progress", { step: 1 });
  const response = await read("md");
  expect(response.headers.get("content-disposition")).toBe(
    'attachment; filename="codepiper-saved-cl.md"'
  );
  const text = await response.text();
  expect(text.slice(text.indexOf("\n## "))).toBe(`
## User (2026-01-02T03:04:05.000Z)

Fix it

## Assistant (2026-01-02T03:04:05.000Z)

Yes

**Tool: Bash**

\`\`\`json
{
  "command": "cat x.md"
}
\`\`\`

**Output**

\`\`\`\`
\`\`\`
code
\`\`\`
\`\`\`\`
`);
  expect(text).not.toContain("private");
});

test("JSON has every transcript row across pages, and only those present at the start", async () => {
  const ids = Array.from({ length: 1201 }, (_, i) => add("user", { content: `Message ${i}` }));
  const response = await read("json");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Expected a body");
  const parts = [(await reader.read()).value];
  add("user", { content: "Said during the export" });
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
  }
  const result = await new Response(new Blob(parts as BlobPart[])).json();
  expect(result.session).toMatchObject({ id: "saved-claude-code", cwd: "/project" });
  expect(result.events.map((event: { id: number }) => event.id)).toEqual(ids);
  expect(result.events[0].payload).toEqual({ content: "Message 0" });
});

test("JSON has the tags, and no character that a terminal acts on", async () => {
  db.replaceSessionTags("saved-claude-code", ["urgent", "api"]);
  const content = "\u009b2J clear \u007f";
  add("user", { content });
  const text = await (await read("json")).text();
  expect(text).not.toMatch(/[\u007f-\u009f]/);
  const saved = JSON.parse(text);
  expect(saved.session.tags).toEqual(["urgent", "api"]);
  expect(saved.events[0].payload).toEqual({ content });
});

test("a session that is deleted during its export ends in an error, not in a short file", async () => {
  for (let i = 0; i < 600; i++) add("user", { content: `Message ${i}` });
  const response = await read("json");
  db.db.query("DELETE FROM sessions WHERE id = ?").run("saved-claude-code");
  await expect(response.text()).rejects.toThrow("deleted during its export");
});

test("refuses other formats, unknown sessions and providers without a conversation", async () => {
  expect((await read("html")).status).toBe(400);
  expect((await read("md", "missing")).status).toBe(404);
  expect((await read("md", "saved-codex")).status).toBe(422);
});
