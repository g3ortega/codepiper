// USD per million tokens, standard routing. Unknown cache durations use the five-minute rate.
// https://platform.claude.com/docs/en/about-claude/pricing
export const PRICING_DATE = "2026-12-28";
export const LONG_PROMPT_THRESHOLD = 100_000;

export interface ModelPricing {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

function rates(input: number, output: number, cacheRead: number): ModelPricing {
  return { input, output, cacheWrite: input * 1.25, cacheRead };
}

const opus4 = rates(15, 75, 1.5);
const opus45 = rates(5, 25, 0.5);
const opus55 = rates(4, 20, 0.2);
const sonnet4 = rates(3, 15, 0.3);
const sonnet55 = rates(2, 10, 0.1);
const fable5 = rates(10, 50, 1);
const fable51 = rates(10, 50, 0.25);
const fable52 = rates(8, 40, 0.2);
const longHaiku = rates(0.5, 2.5, 0.05);

export const MODEL_PRICING: Record<string, ModelPricing> = {
  "fable-5.2": fable52,
  "fable-5.1": fable51,
  "fable-5": fable5,
  "mythos-5.2": fable52,
  "mythos-5.1": fable51,
  "mythos-5": fable5,
  "opus-5.6": opus55,
  "opus-5.5": opus55,
  "opus-5": opus45,
  "opus-4.8": opus45,
  "opus-4.7": opus45,
  "opus-4.6": opus45,
  "opus-4.5": opus45,
  "opus-4.1": opus4,
  "opus-4": opus4,
  "sonnet-5.6": sonnet55,
  "sonnet-5.5": sonnet55,
  "sonnet-5": rates(2, 10, 0.2),
  "sonnet-4.6": sonnet4,
  "sonnet-4.5": sonnet4,
  "sonnet-4": sonnet4,
  "haiku-5.5": rates(0.1, 0.5, 0.01),
  "haiku-4.5": rates(1, 5, 0.1),
  "haiku-3.5": rates(0.8, 4, 0.08),
  "haiku-3": rates(0.25, 1.25, 0.03),
};

interface EarlierRate {
  model: string;
  /** The first day of the new price, in UTC. */
  until: string;
  rates: ModelPricing;
}

// When a price changes, move the old one here with the day on which it ended.
// Older usage then keeps the cost that it had.
export const EARLIER_RATES: EarlierRate[] = [];

/** Splits a time range where a price changed, so that each part has a single price per model. */
export function pricePeriods(start: number, end: number) {
  const changes = EARLIER_RATES.map(({ until }) => Date.parse(until)).filter(
    (change) => change > start && change <= end
  );
  const starts = [start, ...new Set(changes.sort((a, b) => a - b))];
  return starts.map((from, index) => {
    const next = starts[index + 1];
    return { start: from, end: next === undefined ? end : next - 1 };
  });
}

function ratesAt(key: string, time: number) {
  const [earlier] = EARLIER_RATES.filter(
    ({ model, until }) => model === key && time < Date.parse(until)
  ).sort((a, b) => a.until.localeCompare(b.until));
  return earlier?.rates ?? MODEL_PRICING[key];
}

export function getPricingForModel(
  model: string,
  longPrompt = false,
  time = Date.now()
): ModelPricing | undefined {
  // Aliases like "opus" move between releases. Only price an identified version.
  const id = model.replace(/-\d{8}$/, "");
  if (id === "claude-3-5-haiku") return ratesAt("haiku-3.5", time);
  if (id === "claude-3-haiku") return ratesAt("haiku-3", time);
  const match = /^(?:claude-)?([a-z]+-\d+)(?:[.-](\d+))?$/.exec(id);
  if (!match) return;
  const key = match[2] ? `${match[1]}.${match[2]}` : match[1];
  if (key === "haiku-5.5" && longPrompt) return longHaiku;
  return key ? ratesAt(key, time) : undefined;
}

export function calculateCost(
  promptTokens: number,
  completionTokens: number,
  cacheCreation: number,
  cacheRead: number,
  pricing: ModelPricing,
  cacheWriteHourTokens = 0
): number {
  return (
    (promptTokens * pricing.input +
      completionTokens * pricing.output +
      (cacheCreation - cacheWriteHourTokens) * pricing.cacheWrite +
      cacheWriteHourTokens * pricing.input * 2 +
      cacheRead * pricing.cacheRead) /
    1_000_000
  );
}
