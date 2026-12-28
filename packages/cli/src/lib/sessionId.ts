import { daemonJson, getSocketPath } from "./api";

export const shortId = /^[0-9a-f]{8}$/i;

export function sessionReference(value: string) {
  if (!/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(value))
    throw new Error("Enter a session ID from codepiper sessions.");
  return shortId.test(value) ? value.toLowerCase() : value;
}

export function matchSessionId(ref: string, ids: readonly string[]) {
  const matches = ids.filter((id) => id.startsWith(ref));
  const id = matches[0];
  if (!id) throw new Error(`No session starts with ${ref}. Check codepiper sessions.`);
  if (matches.length > 1)
    throw new Error(
      `More than one session starts with ${ref}. Use a full ID from codepiper sessions --json.`
    );
  return sessionReference(id);
}

export async function resolveSessionId(value: string, socket = getSocketPath()) {
  const ref = sessionReference(value);
  if (!shortId.test(ref)) return ref;
  const { sessions } = await daemonJson<{ sessions: { id: string }[] }>("/sessions", { socket });
  return matchSessionId(
    ref,
    sessions.map((row) => row.id)
  );
}
