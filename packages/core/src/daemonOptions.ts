import { homedir } from "node:os";
import { join } from "node:path";

export function daemonDatabasePath(): string {
  return process.env.CODEPIPER_DB_PATH || join(homedir(), ".codepiper", "codepiper.db");
}

function portNumber(value: string | undefined, option: string) {
  if (!(value && /^\d+$/.test(value)) || Number(value) > 65535) {
    throw new Error(`${option} requires a port from 0 to 65535.`);
  }
  return Number(value);
}

function pathValue(value: string | undefined, option: string) {
  if (!value?.trim() || value.startsWith("-")) throw new Error(`${option} requires a path.`);
  return value;
}

// Both entry points validate before detaching, opening SQLite or running startup cleanup.
export function parseDaemonStart(args: readonly string[], env = process.env) {
  let web = false;
  let detach = false;
  let port: number | undefined;
  let webDir: string | undefined;
  let socketPath: string | undefined;

  for (let index = 0; index < args.length; index++) {
    switch (args[index]) {
      case "--web":
        web = true;
        break;
      case "--detach":
        detach = true;
        break;
      case "--port":
        if (port !== undefined) throw new Error("Specify --port only once.");
        port = portNumber(args[++index], "--port");
        break;
      case "--web-dir":
        if (webDir) throw new Error("Specify --web-dir only once.");
        webDir = pathValue(args[++index], "--web-dir");
        break;
      case "-s":
      case "--socket":
        if (socketPath) throw new Error("Specify --socket only once.");
        socketPath = pathValue(args[++index], "--socket");
        break;
      default:
        throw new Error("Unknown daemon command or option. Check codepiper daemon --help.");
    }
  }

  if (env.CODEPIPER_WS_PORT) portNumber(env.CODEPIPER_WS_PORT, "CODEPIPER_WS_PORT");
  if (port === undefined && (web || env.NODE_ENV === "development") && env.CODEPIPER_HTTP_PORT) {
    portNumber(env.CODEPIPER_HTTP_PORT, "CODEPIPER_HTTP_PORT");
  }
  return { web, port, webDir, socketPath, detach };
}
