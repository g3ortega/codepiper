/**
 * Hook forwarding command for Claude Code hooks
 *
 * This command is called by Claude Code hooks to forward events to the daemon.
 * It reads JSON from stdin, POSTs to the daemon's hooks endpoint, and handles
 * PermissionRequest responses.
 *
 * Environment variables:
 * - CODEPIPER_UNIX_SOCK: Path to daemon socket
 * - CODEPIPER_SESSION: Session ID for metadata
 * - CODEPIPER_SECRET: Authentication token
 *
 * Exit codes:
 * - 0: Success, including a denied permission request
 * - 1: Error
 */

import { readErrorJson, readJson, responseErrorMessage } from "../lib/api";

interface HookEvent {
  event?: string; // Legacy format
  hook_event_name?: string; // Claude Code 2.1.42+ format
  session_id?: string;
  [key: string]: unknown;
}

interface PermissionResponse {
  decision?: "allow" | "deny" | "ask";
  allow?: boolean; // Backward compatibility with older daemon responses
  denialMessage?: string;
  message?: string;
  updatedInput?: unknown;
  updatedPermissions?: unknown;
}

/** Claude reads a permission answer only in this shape, and only with exit code 0. */
interface ClaudePermissionOutput {
  hookSpecificOutput: {
    hookEventName: "PermissionRequest";
    decision:
      | { behavior: "allow"; updatedInput?: unknown; updatedPermissions?: unknown }
      | { behavior: "deny"; message: string | undefined };
  };
}

async function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];

    process.stdin.on("data", (chunk) => {
      chunks.push(Buffer.from(chunk));
    });

    process.stdin.on("end", () => {
      const data = Buffer.concat(chunks).toString("utf-8");
      resolve(data);
    });

    process.stdin.on("error", (error) => {
      reject(error);
    });

    // Resume stdin to start reading
    process.stdin.resume();
  });
}

function required(name: string, given?: string): string {
  const value = given ?? process.env[name];
  if (!value) {
    throw new Error(
      `${name} environment variable is required. ` +
        "This should be set by the daemon when spawning the session."
    );
  }
  return value;
}

interface ForwardHookResult {
  exitCode: number;
  output?: string;
}

/**
 * Forward hook event to daemon
 */
export async function forwardHook(
  input?: string,
  options?: {
    socketPath?: string;
    sessionId?: string;
    secret?: string;
  }
): Promise<ForwardHookResult> {
  const socketPath = required("CODEPIPER_UNIX_SOCK", options?.socketPath);
  const sessionId = required("CODEPIPER_SESSION", options?.sessionId);
  const secret = required("CODEPIPER_SECRET", options?.secret);

  const eventInput = input ?? (await readStdin());

  if (!eventInput || eventInput.trim() === "") {
    throw new Error("No input received from stdin");
  }

  let hookEvent: HookEvent;
  try {
    hookEvent = JSON.parse(eventInput);
  } catch (error: any) {
    throw new Error(`Invalid JSON input: ${error.message}`);
  }

  // Daemon expects: { sessionId, event, data }
  // Claude Code sends either 'event' (legacy) or 'hook_event_name' (new format)
  const eventName = hookEvent.event || hookEvent.hook_event_name;

  if (!eventName) {
    throw new Error("Missing required field: event or hook_event_name");
  }

  const payload = {
    sessionId,
    event: eventName,
    data: hookEvent,
  };

  let response: Response;
  try {
    response = await fetch("http://localhost/hooks/claude", {
      unix: socketPath,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CodePiper-Secret": secret,
      },
      body: JSON.stringify(payload),
    });
  } catch (error: any) {
    if (error.code === "ENOENT" || error.message?.includes("ENOENT")) {
      throw new Error(`Failed to connect to daemon at ${socketPath}. Is the daemon running?`);
    }
    throw error;
  }

  if (!response.ok) {
    const errorData = await readErrorJson(response);
    throw new Error(responseErrorMessage(response, errorData));
  }

  if (eventName === "PermissionRequest") {
    const decision = await readJson<PermissionResponse>(response);

    // Older daemons answer with allow instead of decision.
    const normalizedDecision =
      decision.decision ??
      (decision.allow === false ? "deny" : decision.allow === true ? "allow" : "ask");

    // Without output Claude Code asks the person.
    if (normalizedDecision === "ask") {
      return { exitCode: 0 };
    }

    const { updatedInput, updatedPermissions } = decision;
    const output: ClaudePermissionOutput = {
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision:
          normalizedDecision === "allow"
            ? { behavior: "allow", updatedInput, updatedPermissions }
            : { behavior: "deny", message: decision.denialMessage ?? decision.message },
      },
    };
    return { exitCode: 0, output: JSON.stringify(output) };
  }

  // Claude Code can add hook output to the conversation, so print nothing.
  return { exitCode: 0 };
}

export async function runHookForwardCommand(): Promise<void> {
  const result = await forwardHook();

  if (result.output) console.log(result.output);
  process.exit(result.exitCode);
}
