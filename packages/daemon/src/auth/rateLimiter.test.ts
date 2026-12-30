import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { RateLimiter } from "./rateLimiter";

describe("RateLimiter", () => {
  let limiter: RateLimiter;
  const key = "192.168.1.1";

  function fail(from: string, times: number) {
    for (let i = 0; i < times; i++) limiter.recordFailure(from);
  }

  beforeEach(() => {
    limiter = new RateLimiter();
  });

  afterEach(() => {
    limiter.destroy();
  });

  it("should allow requests below threshold", () => {
    fail(key, 4);
    expect(limiter.check(key).allowed).toBe(true);
  });

  it("should lock after 5 failures within 15 minutes", () => {
    fail(key, 5);
    const result = limiter.check(key);
    expect(result.allowed).toBe(false);
    expect(result.retryAfterMs).toBeGreaterThan(0);
    expect(result.retryAfterMs).toBeLessThanOrEqual(15 * 60 * 1000);
  });

  it("should reset on successful login", () => {
    fail(key, 4);
    limiter.recordSuccess(key);
    expect(limiter.check(key).allowed).toBe(true);
  });

  it("should track different keys independently", () => {
    fail("ip-1", 5);
    expect(limiter.check("ip-1").allowed).toBe(false);
    expect(limiter.check("ip-2").allowed).toBe(true);
  });

  it("should return allowed after lock expires", () => {
    fail(key, 5);
    expect(limiter.check(key).allowed).toBe(false);

    // Manually expire the lock by manipulating internal state
    (limiter as any).attempts.get(key).lockedUntil = Date.now() - 1;
    expect(limiter.check(key).allowed).toBe(true);
  });

  it("should clean up on destroy", () => {
    limiter.recordFailure("key1");
    limiter.recordFailure("key2");
    limiter.destroy();
    // After destroy, internal map should be empty
    expect((limiter as any).attempts.size).toBe(0);
  });
});
