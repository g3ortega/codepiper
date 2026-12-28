import { readErrorJson, responseErrorMessage } from "../lib/api";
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
  const payload = {
    keys: options.keys,
  };

  try {
    const response = await fetch(`http://localhost/sessions/${options.sessionId}/keys`, {
      unix: options.socket,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errorData = await readErrorJson(response);
      throw new Error(responseErrorMessage(response, errorData));
    }
  } catch (error: any) {
    if (error.code === "ENOENT" || error.message?.includes("ENOENT")) {
      throw new Error(`Failed to connect to daemon at ${options.socket}. Is the daemon running?`);
    }
    throw error;
  }
}

export async function runKeysCommand(args: string[]): Promise<void> {
  const options = parseKeysOptions(args);
  options.sessionId = await resolveSessionId(options.sessionId, options.socket);

  await sendKeys(options);

  console.log(`Keys sent to session ${options.sessionId}: ${options.keys.join(", ")}`);
}
