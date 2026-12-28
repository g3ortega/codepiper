import { resolve } from "node:path";
import {
  type BillingMode,
  type ProviderId,
  type SessionHandle,
  SUPPORTED_PROVIDERS,
} from "@codepiper/core";
import { isLaunchId, LAUNCH_HEADER } from "@codepiper/core/src/sessionLaunch";
import { daemonFetch, daemonJson, daemonPost, readErrorJson, readJson } from "../lib/api";
import { getRequiredValue } from "../lib/args";

export interface StartOptions {
  provider: ProviderId;
  dir: string;
  socket: string;
  additionalArgs?: string[];
  billingMode?: BillingMode;
  dangerous?: boolean;
  envSetIds?: string[];
  worktree?: { branch: string; createBranch: boolean; keep?: boolean; startPoint?: string };
  workspaceId?: string;
  launchId?: string;
  validate?: boolean;
}

export type ParsedStartOptions = StartOptions;

function startValue(args: string[], index: number, flag: string) {
  const value = getRequiredValue(args, index, flag);
  if (!value.trim() || value.startsWith("-")) throw new Error(`${flag} requires a value`);
  return value;
}

export function parseStartOptions(args: string[]): ParsedStartOptions {
  let provider: string | undefined;
  let dir: string = process.cwd();
  let socket: string = "/tmp/codepiper.sock";
  let billingMode: BillingMode | undefined;
  let dangerous = false;
  const envSetIds: string[] = [];
  let useWorktree = false;
  let keep = false;
  let startPoint: string | undefined;
  let branch: string | undefined;
  let createBranch = true;
  let workspaceId: string | undefined;
  let launchId: string | undefined;
  let validate = false;
  const additionalArgs: string[] = [];

  let inAdditionalArgs = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) {
      continue;
    }

    if (inAdditionalArgs) {
      additionalArgs.push(arg);
      continue;
    }

    if (arg === "--") {
      inAdditionalArgs = true;
      continue;
    }

    if (arg === "--provider" || arg === "-p") {
      provider = startValue(args, i, arg);
      i++;
    } else if (arg === "--dir" || arg === "-d") {
      dir = resolve(startValue(args, i, arg));
      i++;
    } else if (arg === "--socket" || arg === "-s") {
      socket = startValue(args, i, arg);
      i++;
    } else if (arg === "--billing" || arg === "-b") {
      const mode = startValue(args, i, arg);
      i++;
      if (mode !== "subscription" && mode !== "api") {
        throw new Error(`Invalid billing mode: ${mode}. Must be "subscription" or "api"`);
      }
      billingMode = mode as BillingMode;
    } else if (arg === "--env-set") {
      envSetIds.push(startValue(args, i, arg));
      i++;
    } else if (arg === "--worktree") {
      useWorktree = true;
    } else if (arg === "--create-branch" || arg === "--branch") {
      if (branch !== undefined) throw new Error("Choose one worktree branch");
      useWorktree = true;
      branch = startValue(args, i, arg);
      createBranch = arg === "--create-branch";
      i++;
    } else if (arg === "--keep-worktree") {
      keep = true;
      useWorktree = true;
    } else if (arg === "--base") {
      startPoint = startValue(args, i, arg);
      useWorktree = true;
      i++;
    } else if (arg === "--workspace") {
      workspaceId = startValue(args, i, arg);
      i++;
    } else if (arg === "--launch-id" || arg.startsWith("--launch-id=")) {
      if (launchId !== undefined) throw new Error("Supply --launch-id only once.");
      const value = arg === "--launch-id" ? args[++i] : arg.slice("--launch-id=".length);
      if (!isLaunchId(value)) throw new Error("Supply a lowercase UUID v4 for --launch-id.");
      launchId = value;
    } else if (arg === "--validate") {
      validate = true;
    } else if (arg === "--dangerous") {
      dangerous = true;
    } else {
      throw new Error(
        "Unknown start argument. Check start --help or put provider arguments after --."
      );
    }
  }

  if (!provider) {
    throw new Error("--provider is required");
  }

  const resolvedProvider = provider === "claude" ? "claude-code" : provider;
  if (!SUPPORTED_PROVIDERS.some((id) => id === resolvedProvider)) {
    throw new Error(
      `Invalid provider: ${provider}. Valid options: ${SUPPORTED_PROVIDERS.join(", ")}`
    );
  }
  if (resolvedProvider === "opencode") {
    if (dangerous) {
      throw new Error("OpenCode does not support --dangerous in CodePiper.");
    }
    if (additionalArgs.length > 0) {
      throw new Error("OpenCode starts interactively. Remove the extra arguments after --.");
    }
  }

  const parsed: ParsedStartOptions = {
    provider: resolvedProvider,
    dir,
    socket,
  };
  if (additionalArgs.length > 0) {
    parsed.additionalArgs = additionalArgs;
  }
  if (billingMode !== undefined) {
    parsed.billingMode = billingMode;
  }
  if (dangerous) {
    parsed.dangerous = true;
  }
  if (envSetIds.length > 0) {
    parsed.envSetIds = envSetIds;
  }
  if (useWorktree) {
    if (startPoint && !createBranch) throw new Error("--base requires a new branch");
    parsed.worktree = {
      branch: branch ?? `codepiper/${crypto.randomUUID().slice(0, 12)}`,
      createBranch,
      ...(keep && { keep }),
      ...(startPoint && { startPoint }),
    };
  }
  if (workspaceId !== undefined) {
    parsed.workspaceId = workspaceId;
  }
  if (launchId) parsed.launchId = launchId;
  if (validate) {
    parsed.validate = true;
  }

  return parsed;
}

export async function startSession(options: StartOptions): Promise<SessionHandle> {
  const { launchId } = options;
  if (launchId !== undefined && !isLaunchId(launchId))
    throw new Error("Supply a lowercase UUID v4 for --launch-id.");
  const connection = { socket: options.socket };
  const cwd = options.workspaceId
    ? (
        await daemonJson<{ workspace: { path: string } }>(
          `/workspaces/${encodeURIComponent(options.workspaceId)}`,
          connection
        )
      ).workspace.path
    : options.dir;
  let worktree = options.worktree;
  if (options.validate) {
    const check = await daemonPost<{
      valid: boolean;
      errors: string[];
      warnings: string[];
      baseCommit?: string | null;
    }>(
      options.worktree ? "/sessions/validate-git" : "/sessions/validate",
      { cwd, ...options.worktree },
      connection
    );
    if (!check.valid) throw new Error(check.errors.join(". ") || "Validation failed");
    if (worktree?.createBranch && check.baseCommit)
      worktree = { ...worktree, startPoint: check.baseCommit };
    for (const warning of check.warnings) console.warn(warning);
  }
  const payload: Record<string, unknown> = {
    provider: options.provider,
    cwd,
    args: options.additionalArgs,
  };
  if (options.billingMode) payload.billingMode = options.billingMode;
  if (options.dangerous) payload.dangerousMode = true;
  if (options.envSetIds) payload.envSetIds = options.envSetIds;
  if (worktree) payload.worktree = worktree;

  const lookup = `Check the same daemon with codepiper sessions --launch-id ${launchId}`;
  let response: Response;
  try {
    response = await daemonFetch("/sessions", {
      ...connection,
      method: "POST",
      ...(launchId && { acceptedStatus: 409, redirect: "error" as const }),
      headers: {
        "Content-Type": "application/json",
        ...(launchId && { [LAUNCH_HEADER]: launchId }),
      },
      body: JSON.stringify(payload),
    });
    if (response.ok) {
      const { session } = await readJson<{ session: SessionHandle }>(response);
      if (!session?.id) throw new Error("The daemon returned no session ID.");
      return {
        id: session.id,
        provider: session.provider,
        cwd: session.cwd,
        status: session.status,
        createdAt: new Date(session.createdAt),
        updatedAt: new Date(session.updatedAt),
        ...(session.pid !== undefined && { pid: session.pid }),
        ...(session.transcriptPath !== undefined && { transcriptPath: session.transcriptPath }),
        ...(session.metadata !== undefined && { metadata: session.metadata }),
      };
    }
  } catch (error) {
    if (!launchId) throw error;
    throw new Error(`Could not confirm session startup. ${lookup}`);
  }

  const data = await readErrorJson(response);
  const recorded = data?.launch;
  if (
    recorded &&
    typeof recorded === "object" &&
    "launchId" in recorded &&
    recorded.launchId === launchId
  ) {
    throw new Error(`This session launch was already recorded. ${lookup}`);
  }
  if (!recorded) throw new Error("Launch declined. Check session capacity and existing terminals.");
  throw new Error(`Could not confirm session startup. ${lookup}`);
}

// ANSI color codes
const colors = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
  gray: "\x1b[90m",
};

export async function runStartCommand(args: string[]): Promise<void> {
  const options = parseStartOptions(args);

  console.log(
    `${colors.dim}Starting ${colors.cyan}${options.provider}${colors.dim} session in ${colors.reset}${options.workspaceId ? `workspace ${options.workspaceId}` : options.dir}${colors.dim}...${colors.reset}`
  );
  if (options.dangerous) {
    console.log(
      `${colors.yellow}Warning:${colors.reset} dangerous mode enabled — CodePiper policy checks are bypassed for this session.`
    );
  }

  const session = await startSession(options);

  console.log(
    `\n${colors.green}✓${colors.reset} ${colors.bold}Session created successfully!${colors.reset}`
  );
  console.log(
    `  ${colors.dim}ID:${colors.reset}        ${colors.cyan}${session.id}${colors.reset}`
  );
  console.log(`  ${colors.dim}Provider:${colors.reset}  ${session.provider}`);
  console.log(`  ${colors.dim}Directory:${colors.reset} ${session.cwd}`);
  console.log(
    `  ${colors.dim}Status:${colors.reset}    ${colors.yellow}${session.status}${colors.reset}`
  );

  if (options.worktree) {
    console.log(
      `  Branch: ${options.worktree.branch}${options.worktree.keep ? " (checkout retained)" : ""}`
    );
  }
  if (session.pid) {
    console.log(`  ${colors.dim}PID:${colors.reset}       ${session.pid}`);
  }

  // Show output log location
  console.log(
    `  ${colors.dim}Output:${colors.reset}    ${colors.gray}~/.codepiper/sessions/${session.id}/output.log${colors.reset}`
  );

  console.log(`\n${colors.bold}Next steps:${colors.reset}`);
  console.log(
    `  ${colors.cyan}codepiper attach ${session.id}${colors.reset}     ${colors.dim}# Attach to session${colors.reset}`
  );
  if (session.provider === "opencode") {
    console.log(
      "  In OpenCode, use /models to choose a model or /sessions to reopen a conversation."
    );
    return;
  }
  console.log(
    `  ${colors.cyan}codepiper send ${session.id} "prompt"${colors.reset}  ${colors.dim}# Send input${colors.reset}`
  );
  console.log(
    `  ${colors.cyan}codepiper logs ${session.id}${colors.reset}            ${colors.dim}# View events${colors.reset}`
  );
}
