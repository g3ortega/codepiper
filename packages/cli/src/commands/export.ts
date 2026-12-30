import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import { daemonFetch, getSocketPath } from "../lib/api";
import { resolveSessionId } from "../lib/sessionId";

const usage = "Usage: codepiper export <session-id> [--format md|json] [--output <file>]";

export async function runExportCommand(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      socket: { type: "string", short: "s" },
      format: { type: "string" },
      output: { type: "string", short: "o" },
    },
  });
  const { socket = getSocketPath(), format = "md", output } = values;
  const [id] = positionals;
  if (!(id && positionals.length === 1 && ["md", "json"].includes(format)) || output === "")
    throw new Error(usage);
  const sessionId = await resolveSessionId(id, socket);
  const file = resolve(output ?? `codepiper-${sessionId.slice(0, 8)}.${format}`);
  const { body } = await daemonFetch(`/sessions/${sessionId}/export?format=${format}`, { socket });
  if (!body) throw new Error("The daemon sent no conversation.");
  // An existing file stays as it is. An export that breaks off leaves no half file.
  const target = createWriteStream(file, { flags: "wx", mode: 0o600 });
  let created = false;
  target.once("open", () => {
    created = true;
  });
  const controller = new AbortController();
  const { signal } = controller;
  const stop = () => controller.abort();
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(name, stop);
  try {
    await pipeline(Readable.fromWeb(body), target, { signal });
  } catch (error) {
    if (created) await rm(file, { force: true });
    throw signal.aborted ? new Error("The export was stopped. No file was saved.") : error;
  } finally {
    for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.off(name, stop);
  }
  console.log(`Saved the conversation to ${JSON.stringify(file)}. It can contain secrets.`);
}
