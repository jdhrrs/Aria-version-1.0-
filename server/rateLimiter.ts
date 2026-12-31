import {Request, Response, NextFunction} from 'express';

interface RateLimitStore {
  count: number;
  resetTime: number;
}

const ipLimits = new Map<string, RateLimitStore>();

// Clean up old entries every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [ip, store] of ipLimits.entries()) {
    if (now > store.resetTime) {
      ipLimits.delete(ip);
    }
  }
}, 5 * 60 * 1000);

export function apiRateLimiter(maxRequests = 120, windowMs = 60 * 1000) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown-ip';
    const now = Date.now();

    let store = ipLimits.get(ip);
    if (!store || now > store.resetTime) {
      store = {count: 1, resetTime: now + windowMs};
      ipLimits.set(ip, store);
      return next();
    }

    store.count += 1;
    if (store.count > maxRequests) {
      res.setHeader('Retry-After', Math.ceil((store.resetTime - now) / 1000));
      return res.status(429).json({
        error: 'Rate limit exceeded. Please wait a moment before sending more requests.',
      });
    }

    next();
  };
}
