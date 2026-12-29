import { daemonPost } from "../lib/api";
import { socketPositionals } from "../lib/args";
import { resolveSessionId } from "../lib/sessionId";

export interface KeysOptions {
  sessionId: string;
  keys: string[];
  socket: string;
}

export function parseKeysOptions(args: string[]): KeysOptions {
  const { socket, positionals } = socketPositionals(args);
  const [sessionId, ...keys] = positionals;
  if (!sessionId?.trim() || sessionId.startsWith("-")) throw new Error("session-id is required");

  if (keys.length === 0) {
    throw new Error("at least one key is required");
  }

  return { sessionId, keys, socket };
}

export async function sendKeys(options: KeysOptions): Promise<void> {
  await daemonPost(
    `/sessions/${options.sessionId}/keys`,
    { keys: options.keys },
    { socket: options.socket }
  );
}

export async function runKeysCommand(args: string[]): Promise<void> {
  const options = parseKeysOptions(args);
  options.sessionId = await resolveSessionId(options.sessionId, options.socket);

  await sendKeys(options);

  console.log(`Keys sent to session ${options.sessionId}: ${options.keys.join(", ")}`);
}
