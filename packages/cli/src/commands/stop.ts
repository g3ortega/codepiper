import { daemonFetch } from "../lib/api";
import { socketPositionals } from "../lib/args";
import { colors, success } from "../lib/format";

export async function runStopCommand(args: string[]): Promise<void> {
  const { socket, positionals } = socketPositionals(args);
  const [sessionId] = positionals;
  if (!sessionId) {
    throw new Error("session-id is required");
  }

  if (positionals.length !== 1) throw new Error("Expected one session-id.");

  await daemonFetch(`/sessions/${sessionId}/stop`, {
    method: "POST",
    socket,
  });

  success(`Session ${colors.cyan}${sessionId.slice(0, 8)}...${colors.reset} stopped`);
}
