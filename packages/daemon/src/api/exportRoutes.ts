import {
  type HistoryRole,
  messageText,
  readMessage,
  terminalJson,
} from "../../../core/src/history";
import { getSessionCustomName } from "../../../core/src/sessionLibrary";
import type { SessionHandle } from "../../../core/src/types";
import type { EventRecord } from "../db/db";
import { lastEventId, readEvents } from "../db/history";
import { getProviderDefinition, isProviderId } from "../providers/registry";
import type { RouteContext } from "./routes";

const BATCH = 500;
const SPEAKERS: Record<Exclude<HistoryRole, "tool">, string> = {
  user: "User",
  assistant: "Assistant",
  system: "System",
};

function failure(status: number, error: string) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

function plain(text: string) {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\p{Cc}/gu, (character) => (/[\n\t]/.test(character) ? character : ""));
}

/** The fence is longer than any row of backticks inside it. */
function fenced(text: string, language = "") {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${plain(text)}\n${fence}`;
}

function markdown(session: SessionHandle) {
  let speaker: HistoryRole | undefined;
  const name = plain(getSessionCustomName(session) ?? session.id).replace(/\s+/g, " ");
  return {
    type: "text/markdown; charset=utf-8",
    start: `# ${name}

- Session: ${session.id}
- Provider: ${session.provider}
- Folder: ${plain(session.cwd)}
- Exported: ${new Date().toISOString()}

Thinking is left out. The JSON export has it.
`,
    write(events: EventRecord[]) {
      let text = "";
      for (const event of events) {
        const message = readMessage(event.type, event.payload);
        const words = message && messageText({ ...message, tools: [], results: [] });
        if (!(message && (words || message.tools.length || message.results.length))) continue;
        const { role, tools, results } = message;
        // The replies and tool steps of one turn stand under one heading.
        if (role !== "tool" && (role !== "assistant" || speaker !== role)) {
          text += `\n## ${SPEAKERS[role]} (${event.timestamp.toISOString()})\n`;
          speaker = role;
        }
        const parts = [
          words && plain(words),
          ...tools.map(
            ({ name, input }) =>
              `**Tool: ${plain(name)}**\n\n${fenced(JSON.stringify(input ?? {}, null, 2), "json")}`
          ),
          ...results.map(
            (result) => `**${result.isError ? "Error" : "Output"}**\n\n${fenced(result.text)}`
          ),
        ];
        for (const part of parts) if (part) text += `\n${part}\n`;
      }
      return text;
    },
    end: "",
  };
}

function json(
  { id, provider, cwd, createdAt, updatedAt, ...session }: SessionHandle,
  tags: string[]
) {
  const name = getSessionCustomName(session);
  const about = {
    format: "codepiper-conversation",
    version: 1,
    exportedAt: new Date(),
    session: { id, name, provider, cwd, tags, createdAt, updatedAt },
  };
  let separator = "\n";
  return {
    type: "application/json",
    start: `${terminalJson(about).slice(0, -1)},"events":[`,
    write(events: EventRecord[]) {
      let text = "";
      for (const { id, timestamp, type, payload } of events) {
        text += separator + terminalJson({ id, timestamp, type, payload });
        separator = ",\n";
      }
      return text;
    },
    end: "\n]}\n",
  };
}

async function* exportText(
  { db }: Pick<RouteContext, "db">,
  sessionId: string,
  { start, write, end }: ReturnType<typeof markdown>
) {
  yield start;
  const before = lastEventId(db.db, sessionId) + 1;
  let since = 0;
  let hasMore = true;
  while (hasMore) {
    // Between two parts the daemon answers its other requests.
    await new Promise((resolve) => setImmediate(resolve));
    // A file that ends early without an error would pass for the whole conversation.
    if (!db.getSession(sessionId)) throw new Error("The session was deleted during its export.");
    const page = readEvents(db.db, sessionId, {
      source: "transcript",
      since,
      before,
      limit: BATCH,
    });
    hasMore = page.hasMore;
    since = page.events.at(-1)?.id ?? since;
    const text = write(page.events);
    if (text) yield text;
  }
  if (end) yield end;
}

export async function handleExportSession(
  req: Request,
  { db }: Pick<RouteContext, "db">,
  sessionId: string
): Promise<Response> {
  const format = new URL(req.url).searchParams.get("format") || "md";
  if (format !== "md" && format !== "json") return failure(400, "Use md or json as format.");
  const session = db.getSession(sessionId);
  if (!session) return failure(404, "Session not found.");
  if (
    !(
      isProviderId(session.provider) &&
      getProviderDefinition(session.provider).capabilities.supportsTranscriptTailing
    )
  )
    return failure(422, "This provider does not record its conversation.");
  const writer =
    format === "md" ? markdown(session) : json(session, db.listSessionTags().get(sessionId) ?? []);
  return new Response(exportText({ db }, sessionId, writer), {
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": writer.type,
      "Content-Disposition": `attachment; filename="codepiper-${sessionId.slice(0, 8)}.${format}"`,
    },
  });
}
