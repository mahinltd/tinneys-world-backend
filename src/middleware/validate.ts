import type { NextFunction, Request, Response } from 'express';
import type { ZodTypeAny } from 'zod';
import { isMongoConnected } from '../infrastructure/database/mongo';
import { sanitizeNoSqlInput } from '../utils/security';
import { AppError } from './errorHandler';

export function sanitizeRequestMiddleware(req: Request, _res: Response, next: NextFunction) {
  if (req.body && typeof req.body === 'object') {
    req.body = sanitizeNoSqlInput(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    const cleaned = sanitizeNoSqlInput(req.query);
    for (const key of Object.keys(req.query)) {
      delete (req.query as Record<string, unknown>)[key];
    }
    Object.assign(req.query, cleaned);
  }
  next();
}

export function validateBody<T extends ZodTypeAny>(schema: T) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return next(parsed.error);
    }
    req.body = parsed.data;
    return next();
  };
}

export function validateQuery<T extends ZodTypeAny>(schema: T) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const parsed = schema.safeParse(req.query);
    if (!parsed.success) {
      return next(parsed.error);
    }
    req.validatedQuery = parsed.data;
    return next();
  };
}

export function requireDatabase(_req: Request, _res: Response, next: NextFunction) {
  if (!isMongoConnected()) {
    return next(new AppError(503, 'DB_NOT_CONNECTED', 'DB_NOT_CONNECTED'));
  }
  return next();
}
