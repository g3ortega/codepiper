import { parseArgs } from "node:util";
import type { SessionHandle } from "../../../core";
import { daemonJson, daemonPost, getSocketPath } from "../lib/api";
import { resolveSessionId } from "../lib/sessionId";

const socketOption = { socket: { type: "string", short: "s" } } as const;

async function send<T>(path: string, body: unknown, socket: string) {
  return daemonJson<T>(path, {
    method: "PUT",
    socket,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function runRenameCommand(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { ...socketOption, clear: { type: "boolean" } },
  });
  const [ref, ...words] = positionals;
  const name = words.join(" ").trim();
  if (!ref || !!values.clear === !!name)
    throw new Error("Usage: codepiper rename <session> <name> | --clear");
  const socket = values.socket ?? getSocketPath();
  const id = await resolveSessionId(ref, socket);
  await send(`/sessions/${id}/name`, { name: name || null }, socket);
  console.log(name ? `Renamed ${id} to ${name}.` : `Removed the name of ${id}.`);
}

export async function runTagCommand(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { ...socketOption, remove: { type: "string", multiple: true } },
  });
  const [ref, ...added] = positionals;
  const removed = values.remove ?? [];
  if (!ref) throw new Error("Usage: codepiper tag <session> [tag...] [--remove <tag>]");
  const socket = values.socket ?? getSocketPath();
  const id = await resolveSessionId(ref, socket);
  const { session } = await daemonJson<{ session: SessionHandle }>(`/sessions/${id}`, { socket });
  let tags = session.tags ?? [];
  if (added.length || removed.length) {
    const drop = new Set(removed.map((tag) => tag.trim().toLowerCase()));
    const next = [...tags.filter((tag) => !drop.has(tag)), ...added];
    ({ tags } = await send<{ tags: string[] }>(`/sessions/${id}/tags`, { tags: next }, socket));
  }
  console.log(tags.length ? tags.join(", ") : "No tags.");
}

export async function runResumeCommand(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      ...socketOption,
      model: { type: "string" },
      effort: { type: "string" },
      restart: { type: "boolean" },
    },
  });
  const [ref] = positionals;
  if (!ref || positionals.length !== 1)
    throw new Error("Usage: codepiper resume <session> [--model <id>] [--effort <level>]");
  const { socket = getSocketPath(), ...choice } = values;
  const id = await resolveSessionId(ref, socket);
  const { session } = await daemonPost<{ session: SessionHandle }>(
    `/sessions/${id}/resume`,
    choice,
    { socket }
  );
  console.log(`Resumed ${session.id}.\n\ncodepiper attach ${session.id}`);
}
