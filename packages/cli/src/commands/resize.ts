import { daemonPost } from "../lib/api";
import { socketPositionals } from "../lib/args";
import { colors, success } from "../lib/format";
import { resolveSessionId } from "../lib/sessionId";

export async function runResizeCommand(args: string[]): Promise<void> {
  const { socket, positionals } = socketPositionals(args);
  const [ref, colsStr, rowsStr] = positionals;
  if (positionals.length !== 3 || !ref || !colsStr || !rowsStr) {
    throw new Error("Usage: codepiper resize <session-id> <cols> <rows>");
  }

  const cols = Number(colsStr);
  const rows = Number(rowsStr);

  if (!(Number.isSafeInteger(cols) && Number.isSafeInteger(rows)) || cols < 1 || rows < 1) {
    throw new Error("cols and rows must be positive integers");
  }

  const sessionId = await resolveSessionId(ref, socket);
  await daemonPost(`/sessions/${sessionId}/resize`, { cols, rows }, { socket });

  success(
    `Session ${colors.cyan}${sessionId.slice(0, 8)}...${colors.reset} resized to ${cols}x${rows}`
  );
}
