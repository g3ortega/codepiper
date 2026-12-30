/**
 * In-memory sliding window rate limiter with escalating lockout.
 *
 * Lockout tiers:
 *   - 5 failures in 15 min  → locked 15 min
 *   - 10 failures in 1 hour → locked 1 hour
 *   - 20+ failures in 24 h  → locked 24 hours
 */

interface AttemptRecord {
  count: number;
  firstAt: number;
  lockedUntil: number | null;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterMs?: number;
}

const SMALLEST = { maxAttempts: 5, windowMs: 15 * 60 * 1000, lockMs: 15 * 60 * 1000 };
const MIDDLE = { maxAttempts: 10, windowMs: 60 * 60 * 1000, lockMs: 60 * 60 * 1000 };
const LARGEST = { maxAttempts: 20, windowMs: 24 * 60 * 60 * 1000, lockMs: 24 * 60 * 60 * 1000 };
// Highest first, so the most restrictive tier wins.
const TIERS = [LARGEST, MIDDLE, SMALLEST];

const CLEANUP_INTERVAL_MS = 15 * 60 * 1000;

export class RateLimiter {
  private attempts = new Map<string, AttemptRecord>();
  // Don't keep the process alive just for cleanup
  private readonly cleanupTimer = setInterval(() => this.cleanup(), CLEANUP_INTERVAL_MS).unref();

  check(key: string): RateLimitResult {
    const now = Date.now();
    const record = this.attempts.get(key);

    if (!record) {
      return { allowed: true };
    }

    // If currently locked, check if lock has expired
    if (record.lockedUntil !== null) {
      if (now < record.lockedUntil) {
        return { allowed: false, retryAfterMs: record.lockedUntil - now };
      }
      // Lock expired — reset record
      this.attempts.delete(key);
      return { allowed: true };
    }

    for (const tier of TIERS) {
      if (now - record.firstAt <= tier.windowMs && record.count >= tier.maxAttempts) {
        // Lock the account
        record.lockedUntil = now + tier.lockMs;
        return { allowed: false, retryAfterMs: tier.lockMs };
      }
    }

    // If the smallest window has expired, reset the counter
    if (now - record.firstAt > SMALLEST.windowMs) {
      this.attempts.delete(key);
    }

    return { allowed: true };
  }

  recordFailure(key: string): void {
    const now = Date.now();
    const record = this.attempts.get(key);

    // Outside the largest window, start fresh
    if (!record || now - record.firstAt > LARGEST.windowMs) {
      this.attempts.set(key, { count: 1, firstAt: now, lockedUntil: null });
    } else {
      record.count++;
    }
  }

  recordSuccess(key: string): void {
    this.attempts.delete(key);
  }

  private cleanup(): void {
    const now = Date.now();
    for (const [key, record] of this.attempts) {
      // Remove entries whose largest window has expired and are not locked
      if (now - record.firstAt > LARGEST.windowMs && record.lockedUntil === null) {
        this.attempts.delete(key);
      }
      // Remove entries whose lock has expired
      if (record.lockedUntil !== null && now > record.lockedUntil) {
        this.attempts.delete(key);
      }
    }
  }

  destroy(): void {
    clearInterval(this.cleanupTimer);
    this.attempts.clear();
  }
}
