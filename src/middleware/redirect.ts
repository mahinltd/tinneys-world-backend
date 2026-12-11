import type { NextFunction, Request, Response } from 'express';
import { isMongoConnected } from '../infrastructure/database/mongo';
import { cacheGet, cacheSet } from '../infrastructure/redis/client';
import { Redirect301 } from '../models/Cms';

export async function redirect301Middleware(req: Request, res: Response, next: NextFunction) {
  if (req.method !== 'GET' || req.path.startsWith('/api/')) {
    return next();
  }
  if (!isMongoConnected()) return next();

  try {
    let rules = await cacheGet<Array<{ fromPath: string; toPath: string; statusCode: number }>>(
      'seo:redirects'
    );
    if (!rules) {
      rules = await Redirect301.find({ isActive: true })
        .select('fromPath toPath statusCode')
        .lean();
      await cacheSet('seo:redirects', rules, 300);
    }

    const match = rules.find((r) => r.fromPath === req.path);
    if (match && match.toPath.startsWith('/')) {
      return res.redirect(match.statusCode || 301, match.toPath);
    }
  } catch {
    // Non-blocking
  }
  return next();
}
