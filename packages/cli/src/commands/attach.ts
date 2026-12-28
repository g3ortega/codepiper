import { StringDecoder } from "node:string_decoder";
import {
  daemonFetch,
  getSocketPath,
  readErrorJson,
  readJson,
  responseErrorMessage,
} from "../lib/api";
import { commandValue } from "../lib/args";
import { terminalScreen } from "../lib/screen";
import { resolveSessionId } from "../lib/sessionId";

export interface AttachOptions {
  sessionId: string;
  socket: string;
  follow: boolean;
}

export function parseAttachOptions(args: string[]): AttachOptions {
  let sessionId: string | undefined;
  let socket = getSocketPath();
  let follow = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) {
      continue;
    }

    if (arg === "--socket" || arg === "-s") {
      socket = commandValue(args, i, arg);
      i++;
    } else if (arg === "--follow" || arg === "-f") {
      follow = true;
    } else if (arg === "--") {
      sessionId ??= args[i + 1];
      break;
    } else if (arg.startsWith("-")) {
      throw new Error("Unknown option. Check attach --help.");
    } else if (!sessionId) {
      sessionId = arg;
    }
  }

  if (!sessionId) {
    throw new Error("session-id is required");
  }

  return { sessionId, socket, follow };
}

class SessionOutputUnavailableError extends Error {}

export async function verifySessionExists(sessionId: string, socket: string) {
  const response = await daemonFetch(`/sessions/${sessionId}`, { socket, acceptedStatus: 404 });
  await response.body?.cancel();
  if (response.status === 404) throw new Error(`Session not found: ${sessionId}`);
}

export async function fetchSessionOutput(sessionId: string, socket: string, signal?: AbortSignal) {
  const response = await daemonFetch(`/sessions/${sessionId}/output`, {
    socket,
    acceptedStatus: 409,
    ...(signal && { signal }),
  });
  if (!response.ok)
    throw new SessionOutputUnavailableError(
      responseErrorMessage(response, await readErrorJson(response))
    );
  const data = await readJson<{ output?: string }>(response);
  return typeof data.output === "string" ? data.output : "";
}

export async function attachToSession({ sessionId, socket, follow }: AttachOptions) {
  await verifySessionExists(sessionId, socket);
  const controller = new AbortController();
  const { signal } = controller;
  const stop = () => controller.abort();
  const decoder = new StringDecoder("utf8");
  let pending = Promise.resolve();
  let failed: unknown;
  const onInput = (chunk: Buffer) => {
    const text = decoder.write(chunk);
    if (!text || signal.aborted) return;
    if (text.includes("\x03")) return stop();
    // Serialize input without echoing it. Programs such as password prompts can disable echo.
    pending = pending
      .then(async () => {
        if (signal.aborted) return;
        const response = await daemonFetch(`/sessions/${sessionId}/send`, {
          socket,
          signal,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, newline: false }),
        });
        await response.body?.cancel();
      })
      .catch((error) => {
        if (!signal.aborted) {
          failed = error;
          stop();
        }
      });
  };
  const raw = !follow && process.stdin.isTTY;
  const wasRaw = process.stdin.isRaw ?? false;
  if (process.stderr.isTTY)
    console.error(
      `Attached to ${sessionId}${follow ? " (read-only)" : ""}. Press Ctrl+C to detach.`
    );
  const screen = terminalScreen();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  let opened = false;
  try {
    if (raw) process.stdin.setRawMode(true);
    if (!follow) process.stdin.on("data", onInput);
    while (!signal.aborted) {
      const current = await fetchSessionOutput(sessionId, socket, signal);
      if (signal.aborted) break;
      opened = true;
      screen.update(current);
      await Bun.sleep(100);
    }
  } catch (error) {
    if (!(signal.aborted || (opened && error instanceof SessionOutputUnavailableError)))
      throw error;
  } finally {
    stop();
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    if (!follow) {
      process.stdin.off("data", onInput);
      if (raw) process.stdin.setRawMode(wasRaw);
      process.stdin.pause();
    }
    screen.close();
    await pending;
  }
  if (failed) throw failed;
}

export async function runAttachCommand(args: string[]) {
  const options = parseAttachOptions(args);
  options.sessionId = await resolveSessionId(options.sessionId, options.socket);
  await attachToSession(options);
}
