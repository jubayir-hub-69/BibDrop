import { ValidationError } from '@bibdrop/shared';

export interface RateLimiterOptions {
  /** Fixed window duration in milliseconds. */
  windowMs: number;
  /** Maximum permitted requests per key within `windowMs`. */
  maxRequests: number;
  /** Hard upper bound on tracked keys to prevent unbounded memory growth. Defaults to `10_000`. */
  maxKeys?: number;
  /** Minimum interval between opportunistic expired-entry sweeps in ms. Defaults to `60_000`. */
  pruneIntervalMs?: number;
  /** Optional clock override for deterministic tests. */
  now?: () => number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtMs: number;
  retryAfterSeconds: number;
}

interface Bucket {
  count: number;
  resetAtMs: number;
}

/**
 * Memory-bounded fixed-window per-key rate limiter with lazy pruning and hard capacity cap.
 */
export class MemoryRateLimiter {
  readonly windowMs: number;
  readonly maxRequests: number;
  readonly maxKeys: number;
  readonly pruneIntervalMs: number;

  private readonly now: () => number;
  private readonly buckets = new Map<string, Bucket>();
  private lastPruneAtMs: number;

  constructor(options: RateLimiterOptions) {
    if (!Number.isSafeInteger(options.windowMs) || options.windowMs <= 0) {
      throw new ValidationError('windowMs must be a positive safe integer');
    }
    if (!Number.isSafeInteger(options.maxRequests) || options.maxRequests <= 0) {
      throw new ValidationError('maxRequests must be a positive safe integer');
    }
    const maxKeys = options.maxKeys ?? 10_000;
    if (!Number.isSafeInteger(maxKeys) || maxKeys <= 0) {
      throw new ValidationError('maxKeys must be a positive safe integer');
    }
    const pruneIntervalMs = options.pruneIntervalMs ?? 60_000;
    if (!Number.isSafeInteger(pruneIntervalMs) || pruneIntervalMs <= 0) {
      throw new ValidationError('pruneIntervalMs must be a positive safe integer');
    }

    this.windowMs = options.windowMs;
    this.maxRequests = options.maxRequests;
    this.maxKeys = maxKeys;
    this.pruneIntervalMs = pruneIntervalMs;
    this.now = options.now ?? Date.now;
    this.lastPruneAtMs = this.now();
  }

  get size(): number {
    return this.buckets.size;
  }

  consume(key: string): RateLimitResult {
    const nowMs = this.now();
    this.maybePrune(nowMs);

    const existing = this.buckets.get(key);
    if (existing !== undefined && existing.resetAtMs > nowMs) {
      if (existing.count >= this.maxRequests) {
        const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAtMs - nowMs) / 1000));
        return {
          allowed: false,
          limit: this.maxRequests,
          remaining: 0,
          resetAtMs: existing.resetAtMs,
          retryAfterSeconds,
        };
      }
      existing.count += 1;
      return {
        allowed: true,
        limit: this.maxRequests,
        remaining: this.maxRequests - existing.count,
        resetAtMs: existing.resetAtMs,
        retryAfterSeconds: 0,
      };
    }

    if (existing !== undefined) {
      this.buckets.delete(key);
    }

    if (this.buckets.size >= this.maxKeys) {
      this.prune(nowMs);
      while (this.buckets.size >= this.maxKeys) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey === undefined) {
          break;
        }
        this.buckets.delete(oldestKey);
      }
    }

    const resetAtMs = nowMs + this.windowMs;
    this.buckets.set(key, { count: 1, resetAtMs });
    return {
      allowed: true,
      limit: this.maxRequests,
      remaining: this.maxRequests - 1,
      resetAtMs,
      retryAfterSeconds: 0,
    };
  }

  peek(key: string): RateLimitResult {
    const nowMs = this.now();
    const existing = this.buckets.get(key);
    if (existing === undefined || existing.resetAtMs <= nowMs) {
      return {
        allowed: true,
        limit: this.maxRequests,
        remaining: this.maxRequests,
        resetAtMs: nowMs + this.windowMs,
        retryAfterSeconds: 0,
      };
    }
    const remaining = Math.max(0, this.maxRequests - existing.count);
    return {
      allowed: remaining > 0,
      limit: this.maxRequests,
      remaining,
      resetAtMs: existing.resetAtMs,
      retryAfterSeconds: remaining > 0 ? 0 : Math.max(1, Math.ceil((existing.resetAtMs - nowMs) / 1000)),
    };
  }

  prune(nowMs: number = this.now()): number {
    let removed = 0;
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAtMs <= nowMs) {
        this.buckets.delete(key);
        removed += 1;
      }
    }
    this.lastPruneAtMs = nowMs;
    return removed;
  }

  reset(key?: string): void {
    if (key === undefined) {
      this.buckets.clear();
      return;
    }
    this.buckets.delete(key);
  }

  private maybePrune(nowMs: number): void {
    if (nowMs - this.lastPruneAtMs >= this.pruneIntervalMs) {
      this.prune(nowMs);
    }
  }
}

export function createRateLimiter(options: RateLimiterOptions): MemoryRateLimiter {
  return new MemoryRateLimiter(options);
}
