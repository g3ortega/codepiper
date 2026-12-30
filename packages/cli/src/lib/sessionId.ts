import type { SessionHandle } from "../../../core";
import { buildSessionDisplayNameMap } from "../../../core/src/sessionLibrary";
import { daemonJson, getSocketPath } from "./api";
import { matchRecord } from "./records";

const fullId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** Accept a full ID, the start of one, or the name that codepiper sessions prints. */
export async function resolveSessionId(value: string, socket = getSocketPath()): Promise<string> {
  const ref = value.trim();
  if (fullId.test(ref)) return ref.toLowerCase();
  if (!ref || ref.startsWith("-")) throw new Error("Enter a session ID from codepiper sessions.");
  const { sessions } = await daemonJson<{ sessions: SessionHandle[] }>("/sessions", { socket });
  const names = buildSessionDisplayNameMap(sessions);
  return matchRecord(
    "session",
    ref,
    sessions.map(({ id }) => ({ id, name: names.get(id) }))
  );
}
