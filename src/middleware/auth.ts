import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { hasPermission, STAFF_ROLES, type UserRole } from '../config/roles';
import { cacheGet } from '../infrastructure/redis/client';
import { isMongoConnected } from '../infrastructure/database/mongo';
import { User } from '../models/User';
import { ApiKey } from '../models/Communication';
import { hashToken } from '../utils/security';
import { AppError } from './errorHandler';

export interface AuthContext {
  userId: string;
  role: UserRole;
  permissions: string[];
  isProtectedSuperAdmin?: boolean;
  email?: string;
  name?: string;
  jti?: string;
  tokenType: 'jwt' | 'api_key';
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
      lang?: 'bn' | 'en';
      validatedQuery?: unknown;
      cartSessionId?: string;
    }
  }
}

export interface JwtAccessPayload {
  sub: string;
  role: UserRole;
  jti: string;
  type: 'access';
}

export function signAccessToken(user: { _id: unknown; role: UserRole }, jti: string): string {
  return jwt.sign(
    { sub: String(user._id), role: user.role, jti, type: 'access' } satisfies JwtAccessPayload,
    env.jwt.accessSecret,
    { expiresIn: env.jwt.accessExpiresIn as jwt.SignOptions['expiresIn'] }
  );
}

export function signRefreshToken(user: { _id: unknown; role: UserRole }, jti: string): string {
  return jwt.sign(
    { sub: String(user._id), role: user.role, jti, type: 'refresh' },
    env.jwt.refreshSecret,
    { expiresIn: env.jwt.refreshExpiresIn as jwt.SignOptions['expiresIn'] }
  );
}

function extractBearerOrCookieToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookieToken = req.cookies?.tw_access_token;
  if (typeof cookieToken === 'string' && cookieToken.trim()) {
    return cookieToken.trim();
  }
  return null;
}

async function resolveAuthFromRequest(req: Request): Promise<AuthContext | null> {
  // 1. Check API Key (for mobile app / external integration - Section 85)
  const rawApiKey = req.headers['x-api-key'];
  if (typeof rawApiKey === 'string' && rawApiKey.trim() && isMongoConnected()) {
    const hashed = hashToken(rawApiKey.trim());
    const keyDoc = await ApiKey.findOne({ keyHash: hashed, isActive: true }).lean();
    if (keyDoc && (!keyDoc.expiresAt || keyDoc.expiresAt > new Date())) {
      await ApiKey.updateOne({ _id: keyDoc._id }, { $set: { lastUsedAt: new Date() } }).catch(() => {});
      return {
        userId: String(keyDoc.createdBy || keyDoc._id),
        role: 'admin',
        permissions: keyDoc.permissions || [],
        name: keyDoc.name,
        tokenType: 'api_key',
      };
    }
    return null;
  }

  // 2. Check JWT
  const token = extractBearerOrCookieToken(req);
  if (!token) return null;

  try {
    const decoded = jwt.verify(token, env.jwt.accessSecret) as JwtAccessPayload;
    if (decoded.type !== 'access') return null;

    // Check revocation blacklist in Redis
    const revoked = await cacheGet<boolean>(`revoked_jti:${decoded.jti}`);
    if (revoked) return null;

    if (!isMongoConnected()) {
      return {
        userId: decoded.sub,
        role: decoded.role,
        permissions: [],
        jti: decoded.jti,
        tokenType: 'jwt',
      };
    }

    const user = await User.findById(decoded.sub)
      .select('role permissions isActive isDeleted isProtectedSuperAdmin email name allowedAdminIps')
      .lean();

    if (!user || !user.isActive || user.isDeleted) return null;

    // Optional Admin IP restriction (Section 67)
    if (
      STAFF_ROLES.includes(user.role as UserRole) &&
      Array.isArray(user.allowedAdminIps) &&
      user.allowedAdminIps.length > 0
    ) {
      const clientIp = req.ip || '';
      if (!user.allowedAdminIps.includes(clientIp)) {
        throw new AppError(403, 'FORBIDDEN', 'ADMIN_IP_RESTRICTED');
      }
    }

    return {
      userId: String(user._id),
      role: user.role as UserRole,
      permissions: user.permissions || [],
      isProtectedSuperAdmin: Boolean(user.isProtectedSuperAdmin),
      email: user.email,
      name: user.name,
      jti: decoded.jti,
      tokenType: 'jwt',
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    return null;
  }
}

export async function optionalAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const auth = await resolveAuthFromRequest(req);
    if (auth) req.auth = auth;
    return next();
  } catch (err) {
    return next(err);
  }
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const auth = await resolveAuthFromRequest(req);
    if (!auth) {
      return next(new AppError(401, 'UNAUTHORIZED', 'UNAUTHORIZED'));
    }
    req.auth = auth;
    return next();
  } catch (err) {
    return next(err);
  }
}

export function requirePermission(permission: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) {
      return next(new AppError(401, 'UNAUTHORIZED', 'UNAUTHORIZED'));
    }
    if (!hasPermission(req.auth.role, req.auth.permissions, permission)) {
      return next(new AppError(403, 'FORBIDDEN', 'FORBIDDEN'));
    }
    return next();
  };
}

export function requireRoles(...roles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) {
      return next(new AppError(401, 'UNAUTHORIZED', 'UNAUTHORIZED'));
    }
    if (req.auth.role === 'super_admin' || roles.includes(req.auth.role)) {
      return next();
    }
    return next(new AppError(403, 'FORBIDDEN', 'FORBIDDEN'));
  };
}

export function requireSuperAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.auth) {
    return next(new AppError(401, 'UNAUTHORIZED', 'UNAUTHORIZED'));
  }
  if (req.auth.role !== 'super_admin') {
    return next(new AppError(403, 'FORBIDDEN', 'SUPER_ADMIN_ONLY'));
  }
  return next();
}

export function signSensitiveActionToken(userId: string, actionScope: string): string {
  return jwt.sign(
    { sub: userId, scope: actionScope, type: 'sensitive_action' },
    env.jwt.accessSecret,
    { expiresIn: '5m' }
  );
}

export function requireSensitiveActionConfirmation(expectedScope?: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) {
      return next(new AppError(401, 'UNAUTHORIZED', 'UNAUTHORIZED'));
    }
    const headerToken = req.headers['x-sensitive-action-token'];
    if (typeof headerToken !== 'string' || !headerToken.trim()) {
      return next(new AppError(403, 'SENSITIVE_ACTION_CONFIRMATION_REQUIRED', 'SENSITIVE_ACTION_CONFIRMATION_REQUIRED'));
    }
    try {
      const decoded = jwt.verify(headerToken.trim(), env.jwt.accessSecret) as {
        sub: string;
        scope: string;
        type: string;
      };
      if (
        decoded.type !== 'sensitive_action' ||
        decoded.sub !== req.auth.userId ||
        (expectedScope && decoded.scope !== expectedScope && decoded.scope !== '*')
      ) {
        return next(new AppError(403, 'INVALID_SENSITIVE_ACTION_TOKEN', 'FORBIDDEN'));
      }
      return next();
    } catch {
      return next(new AppError(403, 'INVALID_SENSITIVE_ACTION_TOKEN', 'FORBIDDEN'));
    }
  };
}
