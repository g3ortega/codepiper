import type { ObservedModel } from "./types";

export interface LaunchModel {
  model?: string;
  effort?: string;
  /** Claude Code tries these in order when the model is overloaded or not available. */
  fallbackModels?: string[];
}

export interface SessionModelDetails {
  provider: string;
  launch?: LaunchModel;
  model?: string;
  source?: "transcript" | "unknown";
  observedAt?: string;
  eventId?: number;
  /** The effort in the last hook of Claude Code. */
  effort?: string;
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
  /** The newer model that Codex suggests instead. */
  replacedBy?: string;
}

export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
export const CODEX_EFFORTS = [...CLAUDE_EFFORTS, "ultra", "persistent"];

/** The efforts to accept for a model, given its entry in the installed Codex list. */
export function codexEfforts(model?: BundledModel) {
  return model?.efforts ?? CODEX_EFFORTS.filter((level) => level !== "persistent");
}

export function isModelId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 128 &&
    /^[a-zA-Z0-9][a-zA-Z0-9._:/+@-]*(?:\[1m\])?$/.test(value)
  );
}

export function launchModelFields({ model, effort, fallbackModels }: LaunchModel): LaunchModel {
  return {
    ...(model !== undefined && { model }),
    ...(effort !== undefined && { effort }),
    ...(fallbackModels !== undefined && { fallbackModels }),
  };
}

const MODEL_FLAGS = {
  "claude-code": /^(?:(--model|--effort)(?:=(.*))?)$/s,
  codex: /^(?:(--model|--config)(?:=(.*))?|(-m|-c)=?(.+)?)$/s,
};

/** Take the model and effort out of a provider's own arguments, in any form its CLI accepts. */
export function splitModelArgs(provider: string, args: readonly string[]) {
  const pattern = provider === "codex" ? MODEL_FLAGS.codex : MODEL_FLAGS["claude-code"];
  const choice: LaunchModel = {};
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    const [, long, longValue, short, shortValue] = arg.match(pattern) ?? [];
    const flag = long ?? short;
    const inline = longValue ?? shortValue;
    let value = inline ?? args[i + 1] ?? "";
    let name = flag === "--effort" ? "effort" : "model";
    if (flag === "--config" || flag === "-c") {
      const setting = value.match(/^\s*(model|model_reasoning_effort)\s*=\s*(.*?)\s*$/s);
      name = setting ? (setting[1] === "model" ? "model" : "effort") : "";
      value = setting?.[2]?.replace(/^(["'])(.*)\1$/s, "$2") ?? "";
    }
    if (!(flag && name)) {
      rest.push(arg);
      continue;
    }
    if (inline === undefined) i++;
    if (name === "effort") choice.effort = value;
    else choice.model = value;
  }
  return { choice, args: rest };
}

export function launchModelError(
  provider: string,
  choice: LaunchModel,
  args: readonly string[] = []
): string | undefined {
  const { model, effort, fallbackModels } = choice;
  const chosen = model !== undefined || effort !== undefined;
  if (!chosen && fallbackModels === undefined) return;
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
  if (fallbackModels !== undefined) {
    if (provider !== "claude-code") return "Only Claude Code takes fallback models.";
    if (
      !Array.isArray(fallbackModels) ||
      fallbackModels.length < 1 ||
      fallbackModels.length > 3 ||
      !fallbackModels.every(isModelId)
    )
      return "Enter one to three fallback models. Each is a model ID or alias.";
    if (args.some((arg) => /^--fallback-model(?:=|$)/.test(arg)))
      return "Remove --fallback-model from provider arguments.";
  }
  if (chosen && splitModelArgs(provider, args).args.length < args.length)
    return "Remove model and effort overrides from provider arguments.";
}

export function launchModelArgs(provider: "claude-code" | "codex", choice: LaunchModel): string[] {
  const args = choice.model ? ["--model", choice.model] : [];
  if (choice.effort) {
    if (provider === "codex") args.push("-c", `model_reasoning_effort="${choice.effort}"`);
    else args.push("--effort", choice.effort);
  }
  if (choice.fallbackModels) args.push("--fallback-model", choice.fallbackModels.join(","));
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
  const fallbackModels =
    "fallbackModels" in launch &&
    Array.isArray(launch.fallbackModels) &&
    launch.fallbackModels.every(isModelId)
      ? launch.fallbackModels
      : undefined;
  if (model || effort || fallbackModels)
    return {
      ...(model && { model }),
      ...(effort && { effort }),
      ...(fallbackModels && { fallbackModels }),
    };
}

/** What the CLI reported last, unless it is just the choice at launch. */
export function reportedModel(
  session: Parameters<typeof requestedModel>[0] & { observed?: ObservedModel }
): LaunchModel | undefined {
  const { model, effort } = session.observed ?? {};
  const asked = requestedModel(session);
  // Claude Code reports the full ID of an alias.
  const alias = asked?.model?.replace("[1m]", "");
  const moved = model && !(alias && model.includes(alias));
  if (moved || (effort && asked?.effort && effort !== asked.effort))
    return { ...(model && { model }), ...(effort && { effort }) };
}

export function modelLabel(choice?: LaunchModel | null) {
  const { model, effort, fallbackModels } = choice ?? {};
  if (!(model || effort || fallbackModels)) return "";
  return [
    model || "Provider default",
    effort && `${effort} effort`,
    fallbackModels && `falls back to ${fallbackModels.join(", ")}`,
  ]
    .filter(Boolean)
    .join(" · ");
}
