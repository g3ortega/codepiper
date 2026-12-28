import { launchModelArgs } from "../../../core/src/launchModel";
import type { ProviderBuildCommandArgs } from "./types";

const CODEX_HOST_ACCESS_RUNTIME_ARGS = [
  "--sandbox",
  "danger-full-access",
  "-a",
  "on-request",
] as const;

export function buildCodexCommand(args: ProviderBuildCommandArgs): string[] {
  const command = ["codex"];
  if (args.dangerousMode) {
    command.push("--dangerously-bypass-approvals-and-sandbox");
  } else if (args.codexHostAccessProfileEnabled) {
    command.push(...CODEX_HOST_ACCESS_RUNTIME_ARGS);
  }

  if (args.providerResume) {
    const mode = args.providerResume.mode === "fork" ? "fork" : "resume";
    command.push(mode);
  }
  command.push(...launchModelArgs("codex", args), ...args.providerArgs);
  if (args.providerResume) command.push(args.providerResume.providerSessionId);
  return command;
}
