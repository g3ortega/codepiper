/** Failed probes must not turn a live terminal into a stopped database row. */
export class TmuxUnavailableError extends Error {
  constructor() {
    super("Could not verify the tmux session. Check tmux access and try again.");
  }
}

export class TmuxSessionMissingError extends Error {}

/** Run one tmux command. Null when it got no answer in time. */
export async function runTmuxClient(args: string[], timeout: number, input?: Buffer) {
  // Inherit the environment, so that every command uses the same socket.
  const proc = Bun.spawn(["tmux", ...args], {
    stdin: input ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout,
    killSignal: "SIGKILL",
  });
  const output = Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]).catch(() => ["", ""] as const);
  const code = await proc.exited;
  // The server holds the pipes of its client too. While it hangs, they never end.
  if (proc.signalCode) return null;
  const [stdout, stderr] = await output;
  return { code, stdout, stderr };
}

const serverChanging = Symbol("tmux server changing");
/** The server has no session at all. It is about to end, unless "exit-empty" keeps it. */
const serverEmpty = Symbol("tmux server empty");

async function probeOnce(args: string[], name?: string) {
  try {
    const result = await runTmuxClient(args, 1500);
    if (!result) return null;
    const { code, stdout, stderr } = result;
    if (code === 0) return stderr.trim() ? null : { stdout, missing: false };
    if (stdout.length > 0) return null;
    const reason = stderr.trim();
    if (
      reason === "server exited unexpectedly" ||
      reason === "server is exiting" ||
      reason === "lost server" ||
      /^error connecting to .+ \(Connection reset by peer\)$/.test(reason)
    )
      return serverChanging;
    if (code !== 1) return null;
    if (reason === "no current target") return serverEmpty;

    // A clean host has no socket. A stale socket can instead refuse the connection.
    if (
      /^no server running on .+$/.test(reason) ||
      /^error connecting to .+ \((?:No such file or directory|Connection refused)\)$/.test(
        reason
      ) ||
      (name !== undefined &&
        (reason === `can't find session: ${name}` || reason === `can't find session: =${name}`))
    ) {
      return { stdout: "", missing: true };
    }
  } catch {
    // Missing or inaccessible executable, unavailable streams or failed spawn.
  }
  return null;
}

async function probe(args: string[], name?: string) {
  // The last kill can finish before the socket closes. Retry only the read.
  let empty = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await Bun.sleep(25 * attempt);
    const result = await probeOnce(args, name);
    if (result !== serverChanging && result !== serverEmpty) return result;
    empty = result === serverEmpty;
  }
  return empty ? { stdout: "", missing: true } : null;
}

export async function listTmuxSessionNames(): Promise<Set<string> | null> {
  const result = await probe(["list-sessions", "-F", "#{session_name}"]);
  if (!result) return null;
  return new Set(result.stdout.split("\n").filter((name) => name.startsWith("codepiper-")));
}

export interface PaneStatus {
  dead: boolean;
  /** When the program last wrote, in whole seconds. */
  activity: number;
  cols: number;
  rows: number;
}

/** Every pane by its target, with one tmux process. Null when tmux is unreadable. */
export async function listTmuxPanes(): Promise<Map<string, PaneStatus> | null> {
  const status = "#{pane_dead} #{window_activity} #{window_width} #{window_height}";
  const format = `=#{session_name}:.#{pane_id} ${status}`;
  const result = await probe(["list-panes", "-a", "-F", format]);
  if (!result) return null;
  const panes = new Map<string, PaneStatus>();
  for (const line of result.stdout.split("\n")) {
    const [target, dead, activity, cols, rows] = line.split(" ");
    if (!target) continue;
    panes.set(target, {
      dead: dead === "1",
      activity: Number(activity),
      cols: Number(cols),
      rows: Number(rows),
    });
  }
  return panes;
}

/**
 * The pane of the provider. Every CodePiper version has started it with "env -i", which a pane
 * that a person opened beside it does not have. Undefined when it is gone, null when tmux is
 * unreadable.
 */
export async function findTmuxPane(name: string): Promise<string | undefined | null> {
  const format = "#{pane_id} #{m:*env -i *,#{pane_start_command}}";
  // The colon makes tmux name a missing session, not a missing window.
  const result = await probe(["list-panes", "-s", "-t", `=${name}:`, "-F", format], name);
  if (!result) return null;
  return result.stdout.match(/^(%\d+) 1$/m)?.[1];
}

export async function hasTmuxSession(name: string): Promise<boolean | null> {
  const result = await probe(["has-session", "-t", `=${name}`], name);
  return result && !result.missing;
}
