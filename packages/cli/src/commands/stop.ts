import { daemonFetch } from "../lib/api";
import { socketPositionals } from "../lib/args";
import { colors, success } from "../lib/format";
import { resolveSessionId } from "../lib/sessionId";

async function endSession(action: "stop" | "kill", args: string[]): Promise<void> {
  const { socket, positionals } = socketPositionals(args);
  const [ref] = positionals;
  if (!ref) {
    throw new Error("session-id is required");
  }

  if (positionals.length !== 1) throw new Error("Expected one session-id.");

  const sessionId = await resolveSessionId(ref, socket);
  await daemonFetch(`/sessions/${sessionId}/${action}`, {
    method: "POST",
    socket,
  });

  const result = action === "stop" ? "stopped" : "killed";
  success(`Session ${colors.cyan}${sessionId.slice(0, 8)}...${colors.reset} ${result}`);
}

export const runStopCommand = (args: string[]) => endSession("stop", args);
export const runKillCommand = (args: string[]) => endSession("kill", args);
