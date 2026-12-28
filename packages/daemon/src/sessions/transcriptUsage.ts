export function transcriptUsage(payload: unknown) {
  if (!payload || typeof payload !== "object" || !("message" in payload)) return;
  const { message } = payload;
  if (!message || typeof message !== "object" || !("usage" in message)) return;
  const { usage } = message;
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return;

  function tokens(name: string) {
    const value = (usage as Record<string, unknown>)[name];
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
  }

  const promptTokens = tokens("input_tokens");
  const completionTokens = tokens("output_tokens");
  const cacheCreationInputTokens = tokens("cache_creation_input_tokens");
  const cacheReadInputTokens = tokens("cache_read_input_tokens");
  const totalTokens =
    promptTokens + completionTokens + cacheCreationInputTokens + cacheReadInputTokens;
  if (!Number.isSafeInteger(totalTokens)) return;

  return {
    model: "model" in message && typeof message.model === "string" ? message.model : "unknown",
    promptTokens,
    completionTokens,
    cacheCreationInputTokens,
    cacheReadInputTokens,
    totalTokens,
  };
}
