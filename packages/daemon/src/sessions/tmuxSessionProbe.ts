/** Failed probes must not turn a live terminal into a stopped database row. */
export class TmuxUnavailableError extends Error {
  constructor() {
    super("Could not verify the tmux session. Check tmux access and try again.");
  }
}

export class TmuxSessionMissingError extends Error {}

const serverChanging = Symbol("tmux server changing");

async function probeOnce(args: string[], name?: string) {
  try {
    // Inherit the same environment as TmuxSession.runTmux so probes use the same socket.
    const proc = Bun.spawn(["tmux", ...args], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: 1500,
      killSignal: "SIGKILL",
    });
    const [code, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    if (proc.signalCode) return null;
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
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await Bun.sleep(25 * attempt);
    const result = await probeOnce(args, name);
    if (result !== serverChanging) return result;
  }
  return null;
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

/** The visible pane of every CodePiper terminal, with one tmux process. Null when tmux is unreadable. */
export async function listTmuxPanes(): Promise<Map<string, PaneStatus> | null> {
  const format =
    "#{window_active}#{pane_active} #{pane_dead} #{window_activity} #{window_width} #{window_height} #{session_name}";
  const result = await probe(["list-panes", "-a", "-F", format]);
  if (!result) return null;
  const panes = new Map<string, PaneStatus>();
  for (const line of result.stdout.split("\n")) {
    const [visible, dead, activity, cols, rows, name] = line.split(" ");
    if (visible !== "11" || !name?.startsWith("codepiper-")) continue;
    panes.set(name, {
      dead: dead === "1",
      activity: Number(activity),
      cols: Number(cols),
      rows: Number(rows),
    });
  }
  return panes;
}

export async function hasTmuxSession(name: string): Promise<boolean | null> {
  const result = await probe(["has-session", "-t", `=${name}`], name);
  return result && !result.missing;
}
