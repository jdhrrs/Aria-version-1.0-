import {Request, Response, NextFunction} from 'express';

interface RateLimitStore {
  count: number;
  resetTime: number;
}

const MAX_TRACKED_KEYS = 10_000;

export function createRateLimiter(
  maxRequests = 120,
  windowMs = 60 * 1000,
  bucketPrefix = 'global'
) {
  const ipLimits = new Map<string, RateLimitStore>();

  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, store] of ipLimits.entries()) {
      if (now > store.resetTime) {
        ipLimits.delete(key);
      }
    }
  }, 5 * 60 * 1000);
  cleanupTimer.unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown-ip';
    const key = `${bucketPrefix}:${ip}`;
    const now = Date.now();

    let store = ipLimits.get(key);
    if (!store || now > store.resetTime) {
      if (ipLimits.size >= MAX_TRACKED_KEYS) {
        const oldestKey = ipLimits.keys().next().value;
        if (oldestKey) ipLimits.delete(oldestKey);
      }
      store = {count: 1, resetTime: now + windowMs};
      ipLimits.set(key, store);
    } else {
      store.count += 1;
    }

    const remaining = Math.max(0, maxRequests - store.count);
    const resetSeconds = Math.max(1, Math.ceil((store.resetTime - now) / 1000));
    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(store.resetTime / 1000)));

    if (store.count > maxRequests) {
      res.setHeader('Retry-After', String(resetSeconds));
      return res.status(429).json({
        error: 'Rate limit exceeded. Please wait a moment before sending more requests.',
      });
    }

    next();
  };
}

export function apiRateLimiter(maxRequests = 120, windowMs = 60 * 1000) {
  return createRateLimiter(maxRequests, windowMs, 'route');
}
