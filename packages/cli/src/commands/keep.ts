import { parseArgs } from "node:util";
import { daemonJson, getSocketPath } from "../lib/api";
import { resolveSessionId } from "../lib/sessionId";

export async function runKeepCommand(args: string[]) {
  const { values, positionals, tokens } = parseArgs({
    args,
    allowPositionals: true,
    tokens: true,
    strict: true,
    options: { socket: { type: "string", short: "s" }, off: { type: "boolean" } },
  });
  const [id] = positionals;
  if (
    !id ||
    positionals.length !== 1 ||
    values.socket?.trim() === "" ||
    tokens.filter((token) => token.kind === "option").length !== Object.keys(values).length
  ) {
    throw new Error("Usage: codepiper keep <session-id> [--off] [--socket <path>]");
  }
  const socket = values.socket ?? getSocketPath();
  const sessionId = await resolveSessionId(id, socket);
  const kept = !values.off;
  const saved = await daemonJson<{ kept: boolean }>(`/sessions/${sessionId}/keep`, {
    method: "PUT",
    socket,
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kept }),
  });
  if (saved?.kept !== kept) throw new Error("The daemon did not confirm the retention setting.");
  console.log(
    kept
      ? `Automatic cleanup will skip ${sessionId}.`
      : `Automatic cleanup applies to ${sessionId} again. Older history may expire on the next cleanup.`
  );
}
