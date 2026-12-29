import { daemonPost } from "../lib/api";
import { socketPositionals } from "../lib/args";
import { resolveSessionId } from "../lib/sessionId";

export interface SlashOptions {
  sessionId: string;
  command: string;
  args?: string[];
  socket: string;
}

export function parseSlashOptions(args: string[]): SlashOptions {
  const { socket, positionals } = socketPositionals(args);
  const [sessionId, command, ...commandArgs] = positionals;

  if (!sessionId) {
    throw new Error("session-id is required");
  }

  if (!command) {
    throw new Error("command is required");
  }

  const options: SlashOptions = {
    sessionId,
    command,
    socket,
  };
  if (commandArgs.length > 0) {
    options.args = commandArgs;
  }

  return options;
}

export async function sendSlashCommand(options: SlashOptions): Promise<void> {
  await daemonPost(
    `/sessions/${options.sessionId}/slash`,
    { command: options.command, args: options.args },
    { socket: options.socket }
  );
}

export async function runSlashCommand(args: string[]): Promise<void> {
  const options = parseSlashOptions(args);
  options.sessionId = await resolveSessionId(options.sessionId, options.socket);

  await sendSlashCommand(options);

  const argsStr = options.args ? ` ${options.args.join(" ")}` : "";
  console.log(`Slash command sent to session ${options.sessionId}: /${options.command}${argsStr}`);
}
