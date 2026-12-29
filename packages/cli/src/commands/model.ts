import type { ProviderInfo } from "../../../core";
import {
  CLAUDE_EFFORTS,
  isModelId,
  type LaunchModel,
  launchModelError,
  modelLabel,
  previousModels,
  type SessionModelDetails,
} from "../../../core/src/launchModel";
import { daemonJson } from "../lib/api";
import { socketPositionals } from "../lib/args";
import { resolveSessionId } from "../lib/sessionId";

export function parseModelOptions(args: string[]) {
  const { socket, positionals } = socketPositionals(
    args,
    process.env.CODEPIPER_SOCKET || process.env.CODEPIPER_UNIX_SOCK
  );
  if (positionals.length > 2) throw new Error("Expected a session ID and an optional model.");
  const [sessionId, model] = positionals;
  if (model !== undefined)
    throw new Error(
      "Use /model in the Claude or Codex terminal, or /models in OpenCode. For a new session use start --model."
    );
  return { sessionId, socketPath: socket };
}

// Older daemons accept a session request but silently ignore unknown fields.
export async function checkLaunchModels(
  socket: string,
  providers: string[],
  models: (LaunchModel | null)[]
) {
  const catalog = await daemonJson<{ providers: ProviderInfo[] }>("/providers", { socket });
  for (const [i, choice] of models.entries()) {
    if (!choice) continue;
    const id = providers[i];
    const hints = catalog.providers?.find((provider) => provider.id === id)?.launchHints?.model;
    if (
      !hints ||
      (choice.effort && !hints.efforts.includes(choice.effort)) ||
      (choice.fallbackModels && !hints.fallbacks)
    ) {
      throw new Error(
        `The daemon does not support these model settings for ${id}. Update it or use the provider default.`
      );
    }
  }
}

export async function runModelCommand(args: string[]): Promise<void> {
  const { sessionId, socketPath } = parseModelOptions(args);
  if (!sessionId) throw new Error("Usage: codepiper model <session-id> [--socket <path>]");

  const id = await resolveSessionId(sessionId, socketPath);
  const data = await daemonJson<SessionModelDetails>(`/sessions/${id}/model`, {
    socket: socketPath,
  });
  const request =
    data.launch && !launchModelError(data.provider, data.launch) && modelLabel(data.launch);
  if (request) console.log(`Requested at launch: ${request}`);
  const measured = data.source === "transcript" && isModelId(data.model);
  const stamp = data.observedAt ? new Date(data.observedAt) : undefined;
  const when =
    measured && stamp && Number.isFinite(stamp.getTime()) ? ` (${stamp.toISOString()})` : "";
  console.log(`Last transcript model: ${measured ? data.model : "unknown"}${when}`);
  if (data.effort && CLAUDE_EFFORTS.includes(data.effort))
    console.log(`Last reported effort: ${data.effort}`);
  for (const { model, observedAt, eventId } of previousModels(data)) {
    console.log(
      `Earlier reply: ${model} (${new Date(observedAt).toISOString()}) · event ${eventId}`
    );
  }
  console.log(`Check the terminal with ${data.provider === "opencode" ? "/models" : "/model"}.`);
}
