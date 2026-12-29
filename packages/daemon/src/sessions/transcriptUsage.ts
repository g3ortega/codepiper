import { isRecord } from "../../../core";

function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function transcriptTime(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
  )
    return;
  const date = new Date(value);
  // A date in the future is a wrong clock. The caller then uses the time of reading.
  if (date.getTime() <= Date.now() + 60_000) return date;
}

export function transcriptUsage(payload: unknown) {
  if (!(isRecord(payload) && isRecord(payload.message) && isRecord(payload.message.usage))) return;
  const { message } = payload;
  const usage = payload.message.usage;
  const promptTokens = count(usage.input_tokens) ?? 0;
  const completionTokens = count(usage.output_tokens) ?? 0;
  const cacheReadInputTokens = count(usage.cache_read_input_tokens) ?? 0;
  const split = isRecord(usage.cache_creation) ? usage.cache_creation : {};
  const hour = count(split.ephemeral_1h_input_tokens);
  const minutes = count(split.ephemeral_5m_input_tokens);
  const sum = (hour ?? 0) + (minutes ?? 0);
  const cacheCreationInputTokens = count(usage.cache_creation_input_tokens) ?? sum;
  const totalTokens =
    promptTokens + completionTokens + cacheReadInputTokens + cacheCreationInputTokens;
  if (!(Number.isSafeInteger(totalTokens) && totalTokens)) return;
  const messageId =
    typeof message.id === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(message.id)
      ? message.id
      : undefined;
  const reportedAt = transcriptTime(payload.timestamp);
  return {
    model: typeof message.model === "string" && message.model ? message.model : "unknown",
    promptTokens,
    completionTokens,
    cacheCreationInputTokens,
    cacheReadInputTokens,
    totalTokens,
    ...(messageId && { messageId }),
    ...(reportedAt && { reportedAt }),
    ...(sum === cacheCreationInputTokens &&
      (hour !== undefined || minutes !== undefined) && { cacheWriteHourTokens: hour ?? 0 }),
  };
}
