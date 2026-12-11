import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env';
import { t } from '../config/i18n';
import { cacheGet, incrementRateCounter } from '../infrastructure/redis/client';

export type RateLimitPolicyName =
  | 'api'
  | 'login'
  | 'adminLogin'
  | 'search'
  | 'checkout'
  | 'orderSubmit'
  | 'passwordReset'
  | 'coupon'
  | 'review'
  | 'contact';

const DEFAULT_POLICY_MAP: Record<RateLimitPolicyName, number> = {
  api: env.rateLimit.apiMax,
  login: env.rateLimit.authMax,
  adminLogin: env.rateLimit.adminAuthMax,
  search: env.rateLimit.searchMax,
  checkout: env.rateLimit.checkoutMax,
  orderSubmit: env.rateLimit.orderMax,
  passwordReset: env.rateLimit.authMax,
  coupon: env.rateLimit.couponMax,
  review: env.rateLimit.reviewMax,
  contact: env.rateLimit.contactMax,
};

export function createRateLimiter(policy: RateLimitPolicyName) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const overrides = await cacheGet<Record<string, number>>('config:rate_limits');
      const maxRequests = Math.max(
        1,
        overrides?.[policy] ?? DEFAULT_POLICY_MAP[policy] ?? env.rateLimit.apiMax
      );
      const windowMs = env.rateLimit.windowMs;
      const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
      const key = `rl:${policy}:${clientIp}`;

      const { count, resetAt } = await incrementRateCounter(key, windowMs);
      const remaining = Math.max(0, maxRequests - count);

      res.setHeader('X-RateLimit-Limit', String(maxRequests));
      res.setHeader('X-RateLimit-Remaining', String(remaining));
      res.setHeader('X-RateLimit-Reset', String(Math.ceil(resetAt / 1000)));

      if (count > maxRequests) {
        return res.status(429).json({
          success: false,
          code: 'RATE_LIMITED',
          message: t('RATE_LIMITED', req.lang || 'bn'),
          policy,
          retryAfterSeconds: Math.max(1, Math.ceil((resetAt - Date.now()) / 1000)),
        });
      }

      return next();
    } catch {
      return next();
    }
  };
}
