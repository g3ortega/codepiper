import { requiredBun } from "../../../core/src/runtime";
import { daemonJson, getSocketPath } from "../lib/api";
import { commandValue } from "../lib/args";
import { colors } from "../lib/format";

export interface DoctorOptions {
  socket: string;
}

interface ToolCheck {
  installed: boolean;
  path?: string;
  version?: string;
  versionOk?: boolean;
  error?: string;
}

interface DaemonCheckResult {
  running: boolean;
  version?: string;
  error?: string;
}

interface PlatformCheckResult {
  platform: string;
  arch: string;
  supported: boolean;
}

const SUPPORTED_PLATFORMS = new Set(["linux", "darwin"]);
const SUPPORTED_ARCHITECTURES = new Set(["x64", "arm64"]);

export function parseDoctorOptions(args: string[]): DoctorOptions {
  let socket = getSocketPath();

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) {
      continue;
    }

    if (arg === "--socket" || arg === "-s") {
      socket = commandValue(args, i, arg);
      i++;
    } else {
      throw new Error("Unknown argument. Check doctor --help.");
    }
  }

  return { socket };
}

async function readStream(stream: ReadableStream): Promise<string> {
  const buffer = await new Response(stream).arrayBuffer();
  return Buffer.from(buffer).toString("utf-8").trim();
}

/**
 * Check whether a command exists in PATH and retrieve its version.
 * Returns { path, version } on success, or { error } on failure.
 */
async function checkCommand(
  name: string,
  versionFlag: string
): Promise<
  { installed: true; path: string; version: string } | { installed: false; error: string }
> {
  try {
    const whichProc = Bun.spawn(["which", name], {
      stdout: "pipe",
      stderr: "ignore",
      timeout: 3000,
      maxBuffer: 4096,
    });
    const [found, cmdPath] = await Promise.all([whichProc.exited, readStream(whichProc.stdout)]);
    if (found !== 0 || !cmdPath)
      return { installed: false, error: `${name} command not found in PATH` };

    const versionProc = Bun.spawn([cmdPath, versionFlag], {
      stdout: "pipe",
      stderr: "ignore",
      timeout: 5000,
      maxBuffer: 65536,
    });
    const [exit, version] = await Promise.all([versionProc.exited, readStream(versionProc.stdout)]);
    if (exit !== 0) return { installed: false, error: `${name} version check failed` };
    return { installed: true, path: cmdPath, version };
  } catch (error: any) {
    return { installed: false, error: error.message };
  }
}

/** Older releases ignore the whole settings file when they do not know one of its hooks. */
const MINIMUM_CLAUDE = "2.1.101";

export async function checkClaudeInstallation(): Promise<ToolCheck> {
  const result = await checkCommand("claude", "-v");
  if (!result.installed) return result;
  const version = result.version.match(/\d+\.\d+\.\d+/)?.[0];
  return {
    ...result,
    versionOk: version !== undefined && Bun.semver.order(version, MINIMUM_CLAUDE) >= 0,
  };
}

export async function checkCodexInstallation(): Promise<ToolCheck> {
  return checkCommand("codex", "--version");
}

export async function checkOpenCodeInstallation() {
  const result = await checkCommand("opencode", "--version");
  if (!result.installed) return result;

  try {
    const help = Bun.spawn([result.path, "--help"], {
      stdout: "pipe",
      stderr: "ignore",
      timeout: 5000,
      maxBuffer: 1024 * 1024,
    });
    const output = await readStream(help.stdout);
    if ((await help.exited) === 0 && /(?:^|\s)--standalone(?:\s|$)/.test(output)) {
      return result;
    }
  } catch {
    return { installed: false, error: "Could not read opencode --help" } as const;
  }
  return { installed: false, error: "OpenCode CLI must support --standalone" } as const;
}

export async function checkTmux(): Promise<ToolCheck> {
  const result = await checkCommand("tmux", "-V");
  if (!result.installed) return result;

  // Parse version from "tmux 3.4" or "tmux 3.3a"
  const match = result.version.match(/tmux\s+(\d+)\.(\d+)/);
  const majorVersion = match?.[1];
  const versionOk = majorVersion ? Number.parseInt(majorVersion, 10) >= 3 : false;

  return { ...result, versionOk };
}

export async function checkDaemon(socket: string): Promise<DaemonCheckResult> {
  try {
    const { version } = await daemonJson<{ version?: string }>("/health", {
      socket,
      signal: AbortSignal.timeout(5000),
    });
    return { running: true, ...(typeof version === "string" && version && { version }) };
  } catch (error: any) {
    return {
      running: false,
      error: error.message,
    };
  }
}

export function evaluatePlatform(platform: string, arch: string): PlatformCheckResult {
  return {
    platform,
    arch,
    supported: SUPPORTED_PLATFORMS.has(platform) && SUPPORTED_ARCHITECTURES.has(arch),
  };
}

const marks = {
  ok: `${colors.green}✓`,
  warning: `${colors.yellow}⚠`,
  error: `${colors.red}✗`,
};

function printCheckResult(name: string, status: keyof typeof marks, message?: string): void {
  console.log(`${marks[status]}${colors.reset} ${name}${message ? `: ${message}` : ""}`);
}

function reportTool(
  label: string,
  check: ToolCheck,
  missing: "warning" | "error",
  install: string
): void {
  if (!check.installed) {
    printCheckResult(`${label} check`, missing, check.error);
    console.log(install);
    return;
  }
  printCheckResult(`${label} installed`, "ok", `Found at ${check.path}`);
  if (check.version) {
    printCheckResult(
      `${label} version`,
      check.versionOk === false ? "warning" : "ok",
      check.version
    );
  }
}

export async function runDoctorCommand(args: string[]): Promise<void> {
  const options = parseDoctorOptions(args);

  console.log("Running codepiper diagnostics...\n");

  printCheckResult("Bun runtime", "ok", `${Bun.version} (requires ${requiredBun})`);

  // Check platform
  console.log("Checking platform...");
  const platformCheck = evaluatePlatform(process.platform, process.arch);
  const platformStatus = platformCheck.supported ? "ok" : "warning";
  printCheckResult("Platform", platformStatus, `${platformCheck.platform}/${platformCheck.arch}`);
  if (!platformCheck.supported) {
    console.log(
      "  CodePiper is tested on linux/darwin with x64/arm64 architectures.\n" +
        "  Other platforms may work but are not currently in the supported target matrix."
    );
  }

  // Check provider installations
  console.log("Checking provider binaries...");
  const { claudeCheck, codexCheck, openCodeCheck, tmuxCheck, daemonCheck } = await Promise.allKeyed(
    {
      claudeCheck: checkClaudeInstallation(),
      codexCheck: checkCodexInstallation(),
      openCodeCheck: checkOpenCodeInstallation(),
      tmuxCheck: checkTmux(),
      daemonCheck: checkDaemon(options.socket),
    }
  );
  const hasAnyProvider = claudeCheck.installed || codexCheck.installed || openCodeCheck.installed;

  const missing = hasAnyProvider ? "warning" : "error";

  reportTool(
    "Claude Code",
    claudeCheck,
    missing,
    "  Install Claude Code: https://code.claude.com/docs/en/installation"
  );
  if (claudeCheck.installed && !claudeCheck.versionOk) {
    console.log(
      `  CodePiper needs Claude Code ${MINIMUM_CLAUDE} or later. Older versions ignore its hooks, so policies, alerts and waiting states do not work. Run: claude update`
    );
  }
  reportTool(
    "Codex CLI",
    codexCheck,
    missing,
    "  Install Codex CLI: https://developers.openai.com/codex"
  );
  reportTool(
    "OpenCode CLI",
    openCodeCheck,
    missing,
    "  Install OpenCode CLI from https://opencode.ai/docs/"
  );

  if (!hasAnyProvider) {
    console.log("\n  At least one provider binary is required to start sessions.\n");
  } else {
    console.log("");
  }

  // Check tmux
  console.log("\nChecking tmux...");

  reportTool(
    "tmux",
    tmuxCheck,
    "warning",
    "\n  Install tmux: https://github.com/tmux/tmux/wiki/Installing\n"
  );
  if (tmuxCheck.version && !tmuxCheck.versionOk) {
    console.log("\n  tmux 3.0+ is recommended for CodePiper sessions.\n");
  }

  // Check environment
  console.log("\nChecking environment...");
  printCheckResult(
    "API key check",
    "ok",
    process.env.ANTHROPIC_API_KEY
      ? 'ANTHROPIC_API_KEY detected. Claude Code sessions with billingMode "api" use API billing. Default sessions omit this key.'
      : "ANTHROPIC_API_KEY not set. Claude Code defaults to subscription billing."
  );

  // Check daemon
  console.log("\nChecking daemon...");

  if (daemonCheck.running) {
    printCheckResult("Daemon status", "ok", "Daemon is running");
    if (daemonCheck.version) {
      printCheckResult("Daemon version", "ok", daemonCheck.version);
    }
  } else {
    printCheckResult("Daemon status", "error", "Daemon is not running");
    console.log("\n  Start the daemon with:");
    console.log("    codepiper daemon\n");
  }

  console.log("\nDiagnostics complete.");

  // Exit with error code if critical checks failed
  if (!(hasAnyProvider && daemonCheck.running)) {
    process.exit(1);
  }
}
