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
  if (splitModelArgs(provider, args).args.length < args.length)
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
