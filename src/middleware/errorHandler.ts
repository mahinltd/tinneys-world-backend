import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { t, type SupportedLang } from '../config/i18n';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, messageOrKey: string, code = 'APP_ERROR', details?: unknown) {
    super(messageOrKey);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function asyncHandler<T extends Request = Request>(
  fn: (req: T, res: Response, next: NextFunction) => Promise<unknown>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req as T, res, next)).catch(next);
  };
}

export function notFoundHandler(req: Request, res: Response) {
  const lang = (req.lang || 'bn') as SupportedLang;
  res.status(404).json({
    success: false,
    code: 'NOT_FOUND',
    message: t('NOT_FOUND', lang),
    path: req.originalUrl,
  });
}

export function globalErrorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
) {
  const lang = (req.lang || 'bn') as SupportedLang;

  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      success: false,
      code: err.code,
      message: t(err.message, lang),
      ...(err.details ? { details: err.details } : {}),
    });
  }

  if (err instanceof ZodError) {
    return res.status(400).json({
      success: false,
      code: 'VALIDATION_ERROR',
      message: t('VALIDATION_ERROR', lang),
      details: err.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }

  // Mongoose duplicate key
  const anyErr = err as { code?: number; keyPattern?: Record<string, unknown>; message?: string; name?: string };
  if (anyErr?.code === 11000) {
    return res.status(409).json({
      success: false,
      code: 'DUPLICATE_ENTRY',
      message: 'Resource with this unique value already exists',
      fields: Object.keys(anyErr.keyPattern || {}),
    });
  }

  if (anyErr?.name === 'CastError') {
    return res.status(400).json({
      success: false,
      code: 'INVALID_ID',
      message: 'Invalid identifier format',
    });
  }

  console.error('[Unhandled Error]', err);
  return res.status(500).json({
    success: false,
    code: 'INTERNAL_SERVER_ERROR',
    message:
      process.env.NODE_ENV === 'production'
        ? 'An unexpected error occurred'
        : anyErr?.message || 'Internal server error',
  });
}
