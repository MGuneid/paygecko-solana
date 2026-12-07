/**
 * Simple in-memory sliding-window per-IP rate limiter for API routes.
 */

export function createRateLimiter({ maxRequests = 60, windowMs = 60_000 } = {}) {
  const buckets = new Map();

  return function checkLimit(ip) {
    const now = Date.now();
    const key = String(ip || 'unknown');
    const cutoff = now - windowMs;
    const prev = buckets.get(key) || [];
    const recent = prev.filter((ts) => ts > cutoff);

    if (recent.length >= maxRequests) {
      const oldest = recent[0] || now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      buckets.set(key, recent);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec,
      };
    }

    recent.push(now);
    buckets.set(key, recent);
    if (buckets.size > 2000) {
      for (const [k, list] of buckets.entries()) {
        if (!list.some((ts) => ts > cutoff)) buckets.delete(k);
      }
    }
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - recent.length),
      retryAfterSec: 0,
    };
  };
}
