import { isLaunchId, type SessionLaunch } from "@codepiper/core/src/sessionLaunch";

const key = "codepiper.pending-session.v1";

export function newReference() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // randomUUID requires a secure context. getRandomValues also works on a private HTTP host.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

export function readAttempt() {
  try {
    const ref = sessionStorage.getItem(key);
    return isLaunchId(ref) ? ref : undefined;
  } catch {
    return undefined;
  }
}

export function storeAttempt(id: string) {
  try {
    sessionStorage.setItem(key, id);
    return true;
  } catch {
    return false;
  }
}

export function clearAttempt(id?: string) {
  try {
    if (id === undefined || readAttempt() === id) sessionStorage.removeItem(key);
  } catch {
    // The tab still has the in-memory reference if storage is unavailable.
  }
}

export function launchStateMessage(launch: SessionLaunch) {
  switch (launch.state) {
    case "starting":
      return "The daemon recorded the request and is still starting the terminal.";
    case "interrupted":
      return "The daemon restarted before registering a session. Check tmux and any Git worktrees before starting separately.";
    case "failed":
      return "The launch failed before a session was registered. Check the project and any new worktree before starting separately.";
    case "registered":
      return `Session ${launch.sessionId.slice(0, 8)} matches this request. Opening it starts no additional terminal.`;
  }
}
