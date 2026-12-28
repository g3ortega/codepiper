import { describe, expect, test } from "bun:test";
import { calculateCost, getPricingForModel, MODEL_PRICING } from "./pricing";

describe("MODEL_PRICING", () => {
  test("has entries for all expected model families", () => {
    const expected = [
      "opus-4.6",
      "opus-4.5",
      "opus-4.1",
      "opus-4",
      "sonnet-4.5",
      "sonnet-4",
      "haiku-4.5",
      "haiku-3.5",
      "haiku-3",
    ];
    for (const key of expected) {
      expect(MODEL_PRICING[key]).toBeDefined();
      expect(MODEL_PRICING[key].input).toBeGreaterThan(0);
      expect(MODEL_PRICING[key].output).toBeGreaterThan(0);
      expect(MODEL_PRICING[key].cacheWrite).toBeGreaterThan(0);
      expect(MODEL_PRICING[key].cacheRead).toBeGreaterThan(0);
    }
  });

  test("output price is always higher than input price", () => {
    for (const [, pricing] of Object.entries(MODEL_PRICING)) {
      expect(pricing.output).toBeGreaterThan(pricing.input);
    }
  });

  test("cache write price is higher than input price", () => {
    for (const [, pricing] of Object.entries(MODEL_PRICING)) {
      expect(pricing.cacheWrite).toBeGreaterThan(pricing.input);
    }
  });

  test("cache read price is lower than input price", () => {
    for (const [, pricing] of Object.entries(MODEL_PRICING)) {
      expect(pricing.cacheRead).toBeLessThan(pricing.input);
    }
  });
});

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

  test.each([
    ["claude-fable-5-2", 8, 40, 0.2],
    ["claude-mythos-5-1", 10, 50, 0.25],
    ["claude-opus-5-6", 4, 20, 0.2],
    ["claude-opus-4-8", 5, 25, 0.5],
    ["claude-sonnet-5", 2, 10, 0.2],
    ["claude-sonnet-5-6", 2, 10, 0.1],
    ["claude-sonnet-4-6", 3, 15, 0.3],
  ] as const)("uses the published rates for %s", (model, input, output, cacheRead) => {
    expect(getPricingForModel(model)).toEqual({
      input,
      output,
      cacheRead,
      cacheWrite: input * 1.25,
    });
  });
});

describe("calculateCost", () => {
  const sonnetPricing = MODEL_PRICING["sonnet-4.5"];

  test("calculates cost for input tokens only", () => {
    const cost = calculateCost(1_000_000, 0, 0, 0, sonnetPricing);
    expect(cost).toBe(3);
  });

  test("calculates cost for output tokens only", () => {
    const cost = calculateCost(0, 1_000_000, 0, 0, sonnetPricing);
    expect(cost).toBe(15);
  });

  test("calculates cost for cache write only", () => {
    const cost = calculateCost(0, 0, 1_000_000, 0, sonnetPricing);
    expect(cost).toBe(3.75);
  });

  test("calculates cost for cache read only", () => {
    const cost = calculateCost(0, 0, 0, 1_000_000, sonnetPricing);
    expect(cost).toBe(0.3);
  });

  test("calculates combined cost correctly", () => {
    const cost = calculateCost(500_000, 100_000, 200_000, 300_000, sonnetPricing);
    const expected =
      (500_000 / 1_000_000) * 3 +
      (100_000 / 1_000_000) * 15 +
      (200_000 / 1_000_000) * 3.75 +
      (300_000 / 1_000_000) * 0.3;
    expect(cost).toBeCloseTo(expected, 10);
  });

  test("returns 0 for zero tokens", () => {
    expect(calculateCost(0, 0, 0, 0, sonnetPricing)).toBe(0);
  });

  test("handles typical Claude Code session token counts", () => {
    const cost = calculateCost(50_000, 5_000, 40_000, 30_000, sonnetPricing);
    expect(cost).toBeGreaterThan(0);
    expect(cost).toBeLessThan(1);
  });

  test("uses opus pricing correctly", () => {
    const opusPricing = MODEL_PRICING["opus-4.6"];
    const cost = calculateCost(1_000_000, 1_000_000, 0, 0, opusPricing);
    expect(cost).toBe(30);
  });

  test("uses haiku pricing correctly", () => {
    const haikuPricing = MODEL_PRICING["haiku-4.5"];
    const cost = calculateCost(1_000_000, 1_000_000, 0, 0, haikuPricing);
    expect(cost).toBe(6);
  });
});
