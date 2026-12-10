import { RateLimitError } from './errors';

interface BucketEntry {
  timestamps: number[];
}

/**
 * In-memory sliding-window rate limiter.
 *
 * LIMITATION: State lives in process memory per server instance. On multi-instance
 * or serverless hosting (e.g., Vercel Functions / AWS Lambda), each cold container
 * maintains an isolated map. Production serverless deployments should back this
 * interface with a shared store such as Upstash Redis.
 */
class InMemoryRateLimiter {
  private readonly store = new Map<string, BucketEntry>();

  check(
    key: string,
    limit: number,
    windowMs: number,
    now = Date.now(),
  ): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
    const cutoff = now - windowMs;
    const entry = this.store.get(key) ?? { timestamps: [] };
    entry.timestamps = entry.timestamps.filter((ts) => ts > cutoff);

    if (entry.timestamps.length >= limit) {
      const oldest = entry.timestamps[0] ?? now;
      const retryAfterMs = Math.max(1000, oldest + windowMs - now);
      this.store.set(key, entry);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    entry.timestamps.push(now);
    this.store.set(key, entry);

    if (this.store.size > 10_000) {
      this.prune(now, windowMs);
    }

    return {
      allowed: true,
      remaining: Math.max(0, limit - entry.timestamps.length),
      retryAfterSeconds: 0,
    };
  }

  reset(): void {
    this.store.clear();
  }

  private prune(now: number, windowMs: number): void {
    const cutoff = now - windowMs;
    for (const [k, v] of this.store.entries()) {
      v.timestamps = v.timestamps.filter((ts) => ts > cutoff);
      if (v.timestamps.length === 0) {
        this.store.delete(k);
      }
    }
  }
}

export const rateLimiter = new InMemoryRateLimiter();

export function enforceRateLimit(key: string, limit: number, windowMs: number): void {
  const result = rateLimiter.check(key, limit, windowMs);
  if (!result.allowed) {
    throw new RateLimitError(result.retryAfterSeconds);
  }
}

export function getClientIp(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get('x-real-ip')?.trim();
  return realIp || '127.0.0.1';
}
