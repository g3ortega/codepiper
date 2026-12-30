import {
  type LaunchModel,
  launchModelError,
  launchModelFields,
} from "@codepiper/core/src/launchModel";
import type { CreateSessionRequest, ProviderInfo } from "../../types/api";

export function directoryIssue(path: string) {
  if (!path) return;
  if (!path.startsWith("/"))
    return "Use an absolute path on the machine running CodePiper, starting with /.";
  if (path.split("/").includes("..")) return "Use the full directory path without .. segments.";
  if (path.length > 4096) return "The path must be at most 4,096 characters.";
  if (path.includes("\0")) return "Remove the null character from the path.";
}

export function parseArgsInput(input: string): { args: string[]; error?: string } {
  const args: string[] = [];
  let quoted = false;
  let current = "";
  let quote: '"' | "'" | null = null;
  let escapeNext = false;

  for (const ch of input) {
    if (escapeNext) {
      current += ch;
      escapeNext = false;
      continue;
    }

    if (ch === "\\") {
      escapeNext = true;
      continue;
    }

    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      quoted = true;
      continue;
    }

    if (/\s/.test(ch)) {
      if (current.length > 0 || quoted) {
        args.push(current);
        current = "";
        quoted = false;
      }
      continue;
    }

    current += ch;
  }

  if (escapeNext) {
    current += "\\";
  }

  if (quote) {
    return { args: [], error: "Unclosed quote in arguments" };
  }

  if (current.length > 0 || quoted) args.push(current);
  if (args.length > 100) return { args: [], error: "Limit the launch to 100 arguments" };
  if (args.some((value) => value.length > 10_240)) {
    return { args: [], error: "Each argument must be at most 10,240 characters" };
  }
  return { args };
}

export interface LaunchOptions {
  choice?: LaunchModel;
  mode: "new" | "resume" | "fork";
  resumeId: string;
  args: string;
  fallbacks?: string;
  dangerous: boolean;
  envSetIds: string[];
  worktree?: NonNullable<CreateSessionRequest["worktree"]>;
}

export const defaultOptions: LaunchOptions = {
  choice: {},
  mode: "new",
  resumeId: "",
  args: "",
  dangerous: false,
  envSetIds: [],
};

export function prepareLaunch(provider: ProviderInfo, cwd: string, options: LaunchOptions) {
  const terminalOnly = provider.capabilities.interactiveOnly;
  const parsed = parseArgsInput(terminalOnly ? "" : options.args);
  const reserved = provider.launchHints?.dangerousModeFlags;
  const manualBypass = parsed.args.some((arg) => reserved?.includes(arg.split("=", 1)[0]));
  const resume = !terminalOnly && options.mode !== "new";
  const fallbackModels = options.fallbacks?.split(",").flatMap((name) => name.trim() || []);
  const choice: LaunchModel = {
    ...options.choice,
    ...(fallbackModels?.length && { fallbackModels }),
  };
  const request: CreateSessionRequest = {
    provider: provider.id,
    ...launchModelFields(choice),
    cwd,
    dangerousMode:
      !!provider.capabilities.supportsDangerousMode && !terminalOnly && options.dangerous,
    args: parsed.args.length ? parsed.args : undefined,
    envSetIds: options.envSetIds.length ? options.envSetIds : undefined,
    providerResume: resume
      ? {
          mode: options.mode === "fork" ? "fork" : "resume",
          providerSessionId: options.resumeId.trim(),
        }
      : undefined,
    worktree:
      !resume && options.worktree
        ? { ...options.worktree, branch: options.worktree.branch.trim() }
        : undefined,
  };
  const argsError = manualBypass
    ? "Remove the bypass flag and use the Dangerous Mode checkbox to confirm it"
    : parsed.error;
  const modelError = launchModelError(provider.id, choice, parsed.args);
  return { request, argsError, modelError };
}

export function launchOutcomeUnknown(error: unknown) {
  const status = (error as { status?: number } | null)?.status;
  const recorded = (error as { response?: { launch?: unknown } } | null)?.response?.launch;
  return !status || status >= 500 || status === 408 || (status === 409 && !!recorded);
}

export function creationFailure(error: unknown) {
  const status = (error as { status?: number } | null)?.status;
  if (status === 401) return "Sign in again before starting a session.";
  if (status === 403)
    return "The daemon refused this launch. Check the account and provider settings.";
  if (launchOutcomeUnknown(error)) {
    return "CodePiper could not confirm the launch. Check Sessions before trying again to avoid starting it twice.";
  }
  if (status === 404)
    return "A selected resource is no longer available. Check the project and environment sets.";
  if (status === 429) return "Too many requests. Wait a moment, then try again.";
  return "The daemon rejected these settings. Check the project, provider and launch options, then try again.";
}
