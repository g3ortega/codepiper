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

/** Ctrl+], as in telnet. Ctrl+C belongs to the program in the terminal. */
const DETACH = "\x1d";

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

/** The provider of the session. */
export async function verifySessionExists(sessionId: string, socket: string) {
  const response = await daemonFetch(`/sessions/${sessionId}`, { socket, acceptedStatus: 404 });
  if (response.status === 404) throw new Error(`Session not found: ${sessionId}`);
  return (await readJson<{ session?: { provider?: string } }>(response)).session?.provider;
}

/**
 * Shows the session in tmux itself, or returns false when its tmux is not here. Codex and OpenCode
 * stay on the daemon, because it checks their input against the policies.
 */
async function attachWithTmux(sessionId: string, socket: string) {
  // Inside another tmux, its detach key would leave that one.
  if (process.env.TMUX || !(process.stdin.isTTY && process.stdout.isTTY)) return false;
  const target = `=codepiper-${sessionId}`;
  let status = "";
  try {
    const args = ["display-message", "-p", "-t", `${target}:`, "#{status} #{prefix}"];
    const query = Bun.spawnSync(["tmux", ...args], { timeout: 1500, killSignal: "SIGKILL" });
    status = query.stdout.toString().trim();
  } catch {
    // tmux is not installed for this user.
  }
  const [bar, prefix] = status.split(" ");
  if (!prefix) return false;

  // The daemon sets the size of the window, so that the dashboard and tmux agree on it.
  const statusRows = bar === "off" ? 0 : Number(bar) || 1;
  const resize = () =>
    daemonFetch(`/sessions/${sessionId}/resize`, {
      socket,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cols: process.stdout.columns,
        rows: process.stdout.rows - statusRows,
      }),
    }).catch(() => undefined);
  await resize();
  console.error(`Attached to ${sessionId}. Press ${prefix}, then d, to detach.`);
  const client = Bun.spawn(["tmux", "attach-session", "-t", target], {
    stdio: ["inherit", "inherit", "inherit"],
  });
  const stop = () => client.kill();
  process.on("SIGTERM", stop);
  process.stdout.on("resize", resize);
  try {
    process.exitCode = await client.exited;
  } finally {
    process.off("SIGTERM", stop);
    process.stdout.off("resize", resize);
  }
  return true;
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
  const provider = await verifySessionExists(sessionId, socket);
  if (!follow && provider === "claude-code" && (await attachWithTmux(sessionId, socket))) return;
  const controller = new AbortController();
  const { signal } = controller;
  const stop = () => controller.abort();
  const decoder = new StringDecoder("utf8");
  let pending = Promise.resolve();
  let failed: unknown;
  const raw = !follow && process.stdin.isTTY;
  const onInput = (chunk: Buffer) => {
    const typed = decoder.write(chunk);
    const detach = raw ? typed.indexOf(DETACH) : -1;
    const text = detach < 0 ? typed : typed.slice(0, detach);
    // A daemon that does not answer must not hold this terminal.
    if (detach >= 0) setTimeout(stop, 2000).unref();
    // Serialize input without echoing it. Programs such as password prompts can disable echo.
    pending = pending
      .then(async () => {
        if (!text || signal.aborted) return;
        const response = await daemonFetch(`/sessions/${sessionId}/send`, {
          socket,
          signal,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, raw: true }),
        });
        await response.body?.cancel();
      })
      .then(detach < 0 ? undefined : stop)
      .catch((error) => {
        if (!signal.aborted) {
          failed = error;
          stop();
        }
      });
  };
  const wasRaw = process.stdin.isRaw ?? false;
  if (process.stderr.isTTY)
    console.error(
      `Attached to ${sessionId}${follow ? " (read-only)" : ""}. Press Ctrl+${raw ? "]" : "C"} to detach.`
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
