import { describe, expect, test } from "bun:test";
import { calculateCost, getPricingForModel, MODEL_PRICING, type ModelPricing } from "./pricing";

describe("getPricingForModel", () => {
  test.each([
    ["claude-opus-4-6", "opus-4.6"],
    ["opus-4.6", "opus-4.6"],
    ["claude-opus-4-5-20250929", "opus-4.5"],
    ["claude-opus-4-1", "opus-4.1"],
    ["claude-opus-4", "opus-4"],
    ["claude-sonnet-4-5-20250929", "sonnet-4.5"],
    ["sonnet-4.5", "sonnet-4.5"],
    ["claude-sonnet-4", "sonnet-4"],
    ["claude-haiku-4-5-20251001", "haiku-4.5"],
    ["claude-3-5-haiku-20241022", "haiku-3.5"],
    ["haiku-3.5", "haiku-3.5"],
    ["claude-haiku-3", "haiku-3"],
    ["claude-3-haiku-20240307", "haiku-3"],
  ])("recognizes %s", (model, key) => {
    expect(getPricingForModel(model)).toBe(MODEL_PRICING[key]);
  });

  test.each([
    "",
    "unknown-model-xyz",
    "gpt-6",
    "opus",
    "sonnet",
    "haiku",
    "claude-opus-4-9",
    "claude-opus-4-60",
    "custom-claude-opus-4-5",
    "claude-fable-5-2-preview",
    "CLAUDE-OPUS-4-6",
    "constructor",
  ])("leaves %s unpriced", (model) => {
    expect(getPricingForModel(model)).toBeUndefined();
  });

  // Columns as published: input, five-minute write, one-hour write, cache read, output.
  test.each([
    ["claude-fable-5-2", 8, 10, 16, 0.2, 40],
    ["claude-mythos-5-2", 8, 10, 16, 0.2, 40],
    ["claude-fable-5-1", 10, 12.5, 20, 0.25, 50],
    ["claude-mythos-5-1", 10, 12.5, 20, 0.25, 50],
    ["claude-fable-5", 10, 12.5, 20, 1, 50],
    ["claude-mythos-5", 10, 12.5, 20, 1, 50],
    ["claude-opus-5-6", 4, 5, 8, 0.2, 20],
    ["claude-opus-5-5", 4, 5, 8, 0.2, 20],
    ["claude-opus-5", 5, 6.25, 10, 0.5, 25],
    ["claude-opus-4-8", 5, 6.25, 10, 0.5, 25],
    ["claude-opus-4-7", 5, 6.25, 10, 0.5, 25],
    ["claude-opus-4-6", 5, 6.25, 10, 0.5, 25],
    ["claude-opus-4-5", 5, 6.25, 10, 0.5, 25],
    ["claude-opus-4-1", 15, 18.75, 30, 1.5, 75],
    ["claude-opus-4", 15, 18.75, 30, 1.5, 75],
    ["claude-sonnet-5-6", 2, 2.5, 4, 0.1, 10],
    ["claude-sonnet-5-5", 2, 2.5, 4, 0.1, 10],
    ["claude-sonnet-5", 2, 2.5, 4, 0.2, 10],
    ["claude-sonnet-4-6", 3, 3.75, 6, 0.3, 15],
    ["claude-sonnet-4-5", 3, 3.75, 6, 0.3, 15],
    ["claude-sonnet-4", 3, 3.75, 6, 0.3, 15],
    ["claude-haiku-5-5", 0.1, 0.125, 0.2, 0.01, 0.5],
    ["claude-haiku-4-5", 1, 1.25, 2, 0.1, 5],
  ] as const)("uses the published rates for %s", (model, input, write, hour, read, output) => {
    const pricing = getPricingForModel(model) as ModelPricing;
    expect(pricing).toEqual({ input, output, cacheWrite: write, cacheRead: read });
    expect(calculateCost(0, 0, 1_000_000, 0, pricing, 1_000_000)).toBe(hour);
  });
});

test("adds the cost of each token type, with one-hour writes apart", () => {
  const sonnet = MODEL_PRICING["sonnet-4.5"] as ModelPricing;
  expect(calculateCost(500_000, 100_000, 200_000, 300_000, sonnet, 50_000)).toBeCloseTo(3.9525, 10);
});
