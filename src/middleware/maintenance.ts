import type { NextFunction, Request, Response } from 'express';
import { isMongoConnected } from '../infrastructure/database/mongo';
import { cacheGet, cacheSet } from '../infrastructure/redis/client';
import { SiteConfig } from '../models/Cms';

const BYPASS_PREFIXES = [
  '/api/v1/health',
  '/api/v1/auth/admin',
  '/api/v1/auth/super-admin',
  '/api/v1/auth/refresh',
  '/api/v1/admin',
  '/api/v1/docs',
];

export async function maintenanceModeMiddleware(req: Request, res: Response, next: NextFunction) {
  if (req.path === '/' || BYPASS_PREFIXES.some((prefix) => req.path.startsWith(prefix))) {
    return next();
  }

  if (!isMongoConnected()) {
    return next();
  }

  try {
    let maintenance = await cacheGet<{
      enabled: boolean;
      message?: { bn?: string; en?: string };
      allowedIps?: string[];
      estimatedResumeAt?: string;
    }>('cms:maintenance_mode');

    if (!maintenance) {
      const cfg = await SiteConfig.findOne({ key: 'default' }).select('maintenanceMode').lean();
      maintenance = cfg?.maintenanceMode
        ? {
            enabled: Boolean(cfg.maintenanceMode.enabled),
            message: cfg.maintenanceMode.message,
            allowedIps: cfg.maintenanceMode.allowedIps || [],
            estimatedResumeAt: cfg.maintenanceMode.estimatedResumeAt
              ? new Date(cfg.maintenanceMode.estimatedResumeAt).toISOString()
              : undefined,
          }
        : { enabled: false };
      await cacheSet('cms:maintenance_mode', maintenance, 60);
    }

    if (maintenance.enabled) {
      const clientIp = req.ip || '';
      if (maintenance.allowedIps?.includes(clientIp)) {
        return next();
      }
      const lang = req.lang || 'bn';
      return res.status(503).json({
        success: false,
        code: 'MAINTENANCE_MODE',
        message:
          (lang === 'en' ? maintenance.message?.en : maintenance.message?.bn) ||
          'Site is temporarily under maintenance.',
        estimatedResumeAt: maintenance.estimatedResumeAt,
      });
    }
  } catch {
    // Do not block traffic if maintenance check itself errors
  }

  return next();
}
