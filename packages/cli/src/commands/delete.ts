import { parseArgs } from "node:util";
import { daemonJson, getSocketPath } from "../lib/api";
import { resolveSessionId } from "../lib/sessionId";

interface Saved {
  session: { id: string; provider: string; cwd: string; status: string };
}

export async function runDeleteCommand(args: string[], confirmed = askOnTerminal) {
  const { values, positionals, tokens } = parseArgs({
    args,
    allowPositionals: true,
    tokens: true,
    strict: true,
    options: { socket: { type: "string", short: "s" }, yes: { type: "boolean", short: "y" } },
  });
  const [id] = positionals;
  if (
    !id ||
    positionals.length !== 1 ||
    values.socket?.trim() === "" ||
    tokens.filter((token) => token.kind === "option").length !== Object.keys(values).length
  ) {
    throw new Error("Usage: codepiper delete <session-id> [--yes] [--socket <path>]");
  }
  const socket = values.socket ?? getSocketPath();
  const sessionId = await resolveSessionId(id, socket);
  if (!values.yes) {
    const { session } = await daemonJson<Saved>(`/sessions/${sessionId}`, { socket });
    console.log(`${session.provider} · ${session.status} · ${session.cwd}`);
    if (!confirmed(`Delete the saved history of ${sessionId}? This cannot be undone.`)) {
      console.log("Nothing was deleted.");
      return;
    }
  }
  const result = await daemonJson<{ deleted?: boolean }>(`/sessions/${sessionId}`, {
    method: "DELETE",
    socket,
    redirect: "error",
  });
  if (result?.deleted !== true) throw new Error("The daemon did not confirm the deletion.");
  console.log(`Deleted the saved history of ${sessionId}.`);
}

function askOnTerminal(question: string) {
  if (!process.stdin.isTTY) throw new Error("Add --yes to delete without a terminal prompt.");
  return confirm(question);
}
