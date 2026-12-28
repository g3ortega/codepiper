export interface LaunchModel {
  model?: string;
  effort?: string;
}

export interface SessionModelDetails {
  provider: string;
  launch?: LaunchModel;
  model?: string;
  source?: "transcript" | "unknown";
  observedAt?: string;
  eventId?: number;
  previous?: Array<{ model: string; observedAt: string; eventId: number }>;
}

export function previousModels(data?: SessionModelDetails) {
  if (data?.source !== "transcript" || !Array.isArray(data.previous)) return [];
  return data.previous
    .slice(0, 5)
    .filter(
      (row) =>
        isModelId(row?.model) &&
        Number.isSafeInteger(row.eventId) &&
        row.eventId > 0 &&
        typeof row.observedAt === "string" &&
        Number.isFinite(Date.parse(row.observedAt))
    );
}

export interface BundledModel {
  id: string;
  efforts: string[];
  defaultEffort?: string;
}

export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
export const CODEX_EFFORTS = [...CLAUDE_EFFORTS, "ultra", "persistent"];

export function isModelId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 128 &&
    /^[a-zA-Z0-9][a-zA-Z0-9._:/+@-]*(?:\[1m\])?$/.test(value)
  );
}

export function launchModelFields({ model, effort }: LaunchModel): LaunchModel {
  return { ...(model !== undefined && { model }), ...(effort !== undefined && { effort }) };
}

function hasOverride(provider: string, args: readonly string[]) {
  return args.some((arg, i) => {
    if (/^--model(?:=|$)/.test(arg)) return true;
    if (provider === "claude-code") return /^--effort(?:=|$)/.test(arg);
    if (arg.startsWith("-m")) return true;
    const config =
      arg === "-c" || arg === "--config" ? args[i + 1] : arg.match(/^(?:-c=?|--config=)(.+)$/)?.[1];
    return config && /^\s*(?:model|model_reasoning_effort)\s*=/.test(config);
  });
}

export function launchModelError(
  provider: string,
  choice: LaunchModel,
  args: readonly string[] = []
): string | undefined {
  const { model, effort } = choice;
  if (model === undefined && effort === undefined) return;
  if (provider !== "codex" && provider !== "claude-code") {
    return provider === "opencode"
      ? "Choose a model with /models in the OpenCode terminal."
      : "This provider does not accept model settings.";
  }
  if (model !== undefined && !isModelId(model)) {
    return "Enter a model ID or alias of up to 128 characters without spaces.";
  }
  const levels = provider === "codex" ? CODEX_EFFORTS : CLAUDE_EFFORTS;
  if (effort !== undefined && !levels.includes(effort))
    return `Choose an effort level from ${levels.join(", ")}.`;
  if (hasOverride(provider, args))
    return "Remove model and effort overrides from provider arguments.";
}

export function launchModelArgs(provider: "claude-code" | "codex", choice: LaunchModel): string[] {
  const args = choice.model ? ["--model", choice.model] : [];
  if (choice.effort) {
    if (provider === "codex") args.push("-c", `model_reasoning_effort="${choice.effort}"`);
    else args.push("--effort", choice.effort);
  }
  return args;
}

export function requestedModel(session: {
  metadata?: Record<string, unknown>;
}): LaunchModel | undefined {
  const launch = session.metadata?.launch;
  if (!launch || typeof launch !== "object") return;
  const model = "model" in launch && isModelId(launch.model) ? launch.model : undefined;
  const effort =
    "effort" in launch && typeof launch.effort === "string" && /^[a-z]{1,16}$/.test(launch.effort)
      ? launch.effort
      : undefined;
  if (model || effort) return { ...(model && { model }), ...(effort && { effort }) };
}

export function modelLabel(choice?: LaunchModel | null) {
  if (!(choice?.model || choice?.effort)) return "";
  return [choice.model || "Provider default", choice.effort && `${choice.effort} effort`]
    .filter(Boolean)
    .join(" · ");
}
