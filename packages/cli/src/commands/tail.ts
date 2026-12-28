import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { lastLines, terminalScreen } from "../lib/screen";
import { matchSessionId, sessionReference, shortId } from "../lib/sessionId";

export function parseTailOptions(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { follow: { type: "boolean", short: "f" }, lines: { type: "string", short: "n" } },
  });
  if (positionals.length !== 1 || !positionals[0])
    throw new Error("Usage: codepiper tail <session-id> [--lines N] [--follow]");
  const count = values.lines ?? "50";
  if (!(/^\d+$/.test(count) && Number.isSafeInteger(Number(count))))
    throw new Error("--lines requires a non-negative integer.");
  return {
    sessionId: sessionReference(positionals[0]),
    follow: !!values.follow,
    lines: Number(count),
  };
}

export async function runTailCommand(args: string[]) {
  const { sessionId, lines, follow } = parseTailOptions(args);
  const root = join(process.env.HOME || homedir(), ".codepiper", "sessions");
  const id = shortId.test(sessionId) ? matchSessionId(sessionId, await readdir(root)) : sessionId;
  const path = join(root, id, "output.log");
  const read = () => Bun.file(path).text();
  if (!follow) {
    process.stdout.write(lastLines(await read(), lines));
    return;
  }
  const screen = terminalScreen();
  let stopped = false;
  const stop = () => {
    stopped = true;
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  let version: string | undefined;
  try {
    while (!stopped) {
      const file = await stat(path);
      const current = `${file.ino}-${file.mtimeMs}-${file.size}`;
      if (current !== version) {
        screen.update(lastLines(await read(), version && !lines ? Number.MAX_SAFE_INTEGER : lines));
        version = current;
      }
      await Bun.sleep(200);
    }
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    screen.close();
  }
}
