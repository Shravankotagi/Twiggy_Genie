/**
 * Bounded sliding-window rate limiter without background timers.
 * Prunes expired timestamps lazily on check; safe for stateless/single-instance v1.
 */
export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly maxEntries: number;
  private readonly limit: number;
  private readonly windowMs: number;

  constructor(options: { limit: number; windowMs: number; maxEntries?: number }) {
    this.limit = options.limit;
    this.windowMs = options.windowMs;
    this.maxEntries = options.maxEntries ?? 10_000;
  }

  /** Returns true if request is allowed, false if rate limit exceeded. */
  public allow(key: string, nowMs = Date.now()): boolean {
    const cutoff = nowMs - this.windowMs;
    const existing = this.hits.get(key);
    const recent = existing ? existing.filter((t) => t > cutoff) : [];

    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return false;
    }

    if (!this.hits.has(key) && this.hits.size >= this.maxEntries) {
      const oldestKey = this.hits.keys().next().value;
      if (oldestKey !== undefined) {
        this.hits.delete(oldestKey);
      }
    }

    recent.push(nowMs);
    this.hits.set(key, recent);
    return true;
  }
}
