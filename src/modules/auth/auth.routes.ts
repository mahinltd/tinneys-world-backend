import { Router } from 'express';
import { OAuth2Client } from 'google-auth-library';
import jwt from 'jsonwebtoken';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { env } from '../../config/env';
import { STAFF_ROLES, type UserRole } from '../../config/roles';
import type { Request } from 'express';
import { cacheSet } from '../../infrastructure/redis/client';
import {
  requireAuth,
  signAccessToken,
  signRefreshToken,
  signSensitiveActionToken,
} from '../../middleware/auth';
import { asyncHandler, AppError } from '../../middleware/errorHandler';
import { createRateLimiter } from '../../middleware/rateLimit';
import { requireDatabase, validateBody } from '../../middleware/validate';
import { UserSession } from '../../models/Operations';
import { Order } from '../../models/Order';
import { User } from '../../models/User';
import {
  decryptSecret,
  encryptSecret,
  generateRandomToken,
  hashPassword,
  verifyPassword,
} from '../../utils/security';
import { buildOtpAuthUri, generateTotpSecret, verifyTotpToken } from '../../utils/totp';
import { recordAuditLog, recordSecurityEvent } from '../shared/auditAndNotify';

export const authRouter = Router();

const googleClient = new OAuth2Client(
  env.googleOAuth.clientId || undefined,
  env.googleOAuth.clientSecret || undefined,
  env.googleOAuth.redirectUri || undefined
);

function issueTokenPair(user: { _id: unknown; role: UserRole }) {
  const jti = generateRandomToken(16);
  const accessToken = signAccessToken(user, jti);
  const refreshToken = signRefreshToken(user, jti);
  return { accessToken, refreshToken, jti };
}

async function registerLoginSession(userId: unknown, jti: string, req: Request) {
  await UserSession.create({
    userId: userId as Types.ObjectId,
    jti,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
    deviceLabel: String(req.headers['user-agent'] || 'Unknown Device').slice(0, 120),
    isRevoked: false,
    lastActiveAt: new Date(),
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
  }).catch(() => {});
}

async function claimGuestOrdersForUser(user: { _id: unknown; mobile?: string; email?: string }) {
  const matchClauses: Array<Record<string, unknown>> = [];
  if (user.mobile) matchClauses.push({ 'customer.mobile': user.mobile });
  if (user.email) matchClauses.push({ 'customer.email': user.email.toLowerCase() });
  if (!matchClauses.length) return;
  await Order.updateMany(
    { isGuest: true, userId: { $exists: false }, $or: matchClauses },
    { $set: { userId: user._id as Types.ObjectId, isGuest: false } }
  ).catch(() => {});
}

function setAuthCookies(res: import('express').Response, accessToken: string, refreshToken: string) {
  const cookieOpts = {
    httpOnly: true,
    secure: env.isProduction,
    sameSite: env.isProduction ? ('none' as const) : ('lax' as const),
    partitioned: env.isProduction,
  };
  res.cookie('tw_access_token', accessToken, { ...cookieOpts, maxAge: 15 * 60 * 1000 });
  res.cookie('tw_refresh_token', refreshToken, { ...cookieOpts, maxAge: 30 * 24 * 60 * 60 * 1000 });
}

const registerSchema = z.object({
  name: z.string().min(2).max(120),
  email: z.string().email().optional(),
  mobile: z.string().min(10).max(20).optional(),
  password: z.string().min(8).max(128),
  preferredLanguage: z.enum(['bn', 'en']).optional(),
  referralCodeUsed: z.string().max(40).optional(),
  privacyPolicyAccepted: z.boolean().optional(),
  marketingOptIn: z.boolean().optional(),
}).refine((d) => Boolean(d.email || d.mobile), {
  message: 'Either email or mobile number is required',
});

authRouter.post(
  '/register',
  createRateLimiter('login'),
  requireDatabase,
  validateBody(registerSchema),
  asyncHandler(async (req, res) => {
    const { name, email, mobile, password, preferredLanguage, referralCodeUsed, privacyPolicyAccepted, marketingOptIn } =
      req.body;

    let referredBy: Types.ObjectId | undefined;
    if (referralCodeUsed) {
      const referrer = await User.findOne({ referralCode: referralCodeUsed.trim().toUpperCase() }).select('_id');
      if (referrer) referredBy = referrer._id as Types.ObjectId;
    }

    const user = await User.create({
      name,
      email: email?.toLowerCase(),
      mobile,
      passwordHash: hashPassword(password),
      authProvider: 'local',
      role: 'customer',
      preferredLanguage: preferredLanguage || env.defaultLanguage,
      referralCode: `TW-${generateRandomToken(3).toUpperCase()}`,
      referredBy,
      privacyConsent: {
        privacyPolicyAccepted: Boolean(privacyPolicyAccepted),
        cookieConsentAccepted: true,
        marketingOptIn: Boolean(marketingOptIn),
        consentedAt: new Date(),
      },
      lastLoginAt: new Date(),
      lastLoginIp: req.ip,
    });

    const tokens = issueTokenPair({ _id: user._id, role: user.role });
    await registerLoginSession(user._id, tokens.jti, req);
    await claimGuestOrdersForUser(user);
    setAuthCookies(res, tokens.accessToken, tokens.refreshToken);

    res.status(201).json({
      success: true,
      data: {
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          mobile: user.mobile,
          role: user.role,
          preferredLanguage: user.preferredLanguage,
          referralCode: user.referralCode,
        },
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
      },
    });
  })
);

const loginSchema = z.object({
  identifier: z.string().min(3).max(150), // email or mobile
  password: z.string().min(1).max(128),
});

authRouter.post(
  '/login',
  createRateLimiter('login'),
  requireDatabase,
  validateBody(loginSchema),
  asyncHandler(async (req, res) => {
    const { identifier, password } = req.body;
    const clean = identifier.trim();

    const user = await User.findOne({
      $or: [{ email: clean.toLowerCase() }, { mobile: clean }],
      isDeleted: false,
    }).select('+passwordHash');

    if (!user || !user.passwordHash) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'INVALID_CREDENTIALS');
    }

    if (user.lockUntil && user.lockUntil > new Date()) {
      throw new AppError(429, 'RATE_LIMITED', 'ACCOUNT_TEMPORARILY_LOCKED');
    }

    const valid = verifyPassword(password, user.passwordHash);
    if (!valid) {
      user.failedLoginAttempts += 1;
      const locked = user.failedLoginAttempts >= 5;
      if (locked) {
        user.lockUntil = new Date(Date.now() + 15 * 60 * 1000);
      }
      await user.save();
      await recordSecurityEvent({
        req,
        eventType: locked ? 'account_locked' : 'failed_login',
        severity: locked ? 'high' : 'medium',
        userId: String(user._id),
        identifier: clean,
      });
      throw new AppError(401, 'INVALID_CREDENTIALS', 'INVALID_CREDENTIALS');
    }

    if (!user.isActive) {
      throw new AppError(403, 'FORBIDDEN', 'ACCOUNT_DISABLED');
    }

    user.failedLoginAttempts = 0;
    user.lockUntil = undefined;
    user.lastLoginAt = new Date();
    user.lastLoginIp = req.ip;
    await user.save();

    const tokens = issueTokenPair({ _id: user._id, role: user.role });
    await registerLoginSession(user._id, tokens.jti, req);
    await claimGuestOrdersForUser(user);
    setAuthCookies(res, tokens.accessToken, tokens.refreshToken);

    res.json({
      success: true,
      data: {
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          mobile: user.mobile,
          role: user.role,
          permissions: user.permissions,
          preferredLanguage: user.preferredLanguage,
        },
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
      },
    });
  })
);

// Admin & Staff Login (dedicated rate-limit + audit logging + optional MFA code)
const adminLoginSchema = z.object({
  identifier: z.string().min(3).max(150),
  password: z.string().min(1).max(128),
  mfaCode: z.string().optional(),
});

authRouter.post(
  '/admin/login',
  createRateLimiter('adminLogin'),
  requireDatabase,
  validateBody(adminLoginSchema),
  asyncHandler(async (req, res) => {
    const { identifier, password, mfaCode } = req.body;
    const clean = identifier.trim();

    const user = await User.findOne({
      $or: [{ email: clean.toLowerCase() }, { mobile: clean }],
      role: { $in: STAFF_ROLES },
      isDeleted: false,
    }).select('+passwordHash +mfaSecretEncrypted');

    if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
      await Promise.all([
        recordAuditLog({
          req,
          actorEmail: clean,
          action: 'admin_login_failed',
          resource: 'auth',
        }),
        recordSecurityEvent({
          req,
          eventType: 'failed_login',
          severity: 'high',
          identifier: clean,
          details: { portal: 'admin' },
        }),
      ]);
      throw new AppError(401, 'INVALID_CREDENTIALS', 'INVALID_CREDENTIALS');
    }

    if (!user.isActive) {
      throw new AppError(403, 'FORBIDDEN', 'ACCOUNT_DISABLED');
    }

    if (user.allowedAdminIps?.length && !user.allowedAdminIps.includes(req.ip || '')) {
      await recordSecurityEvent({
        req,
        eventType: 'unauthorized_access',
        severity: 'high',
        userId: String(user._id),
        identifier: user.email,
        details: { reason: 'admin_ip_restricted' },
      });
      throw new AppError(403, 'FORBIDDEN', 'ADMIN_IP_RESTRICTED');
    }

    if (user.mfaEnabled) {
      if (!mfaCode) {
        throw new AppError(401, 'Two-factor authentication code is required.', 'MFA_CODE_REQUIRED');
      }
      const decryptedSecret = user.mfaSecretEncrypted ? decryptSecret(user.mfaSecretEncrypted) : '';
      if (!decryptedSecret || !verifyTotpToken(decryptedSecret, String(mfaCode))) {
        await recordSecurityEvent({
          req,
          eventType: '2fa_failed',
          severity: 'high',
          userId: String(user._id),
          identifier: user.email,
        });
        throw new AppError(401, 'Invalid two-factor authentication code.', 'INVALID_2FA_CODE');
      }
    }

    user.lastLoginAt = new Date();
    user.lastLoginIp = req.ip;
    await user.save();

    await recordAuditLog({
      req,
      actorId: String(user._id),
      actorEmail: user.email,
      actorRole: user.role,
      action: 'admin_login_success',
      resource: 'auth',
      resourceId: String(user._id),
    });

    const tokens = issueTokenPair({ _id: user._id, role: user.role });
    await registerLoginSession(user._id, tokens.jti, req);
    setAuthCookies(res, tokens.accessToken, tokens.refreshToken);

    res.json({
      success: true,
      data: {
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          role: user.role,
          permissions: user.permissions,
          isProtectedSuperAdmin: user.isProtectedSuperAdmin,
        },
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
      },
    });
  })
);

// Continue with Google (ID token or Authorization Code exchange)
const googleAuthSchema = z.object({
  idToken: z.string().optional(),
  code: z.string().optional(),
});

authRouter.post(
  '/google',
  createRateLimiter('login'),
  requireDatabase,
  validateBody(googleAuthSchema),
  asyncHandler(async (req, res) => {
    if (!env.googleOAuth.clientId) {
      throw new AppError(503, 'Google OAuth is not configured (GOOGLE_CLIENT_ID missing)', 'GOOGLE_OAUTH_NOT_CONFIGURED');
    }
    const { idToken, code } = req.body;
    let verifiedIdToken = idToken;

    if (!verifiedIdToken && code) {
      const { tokens } = await googleClient.getToken(code);
      verifiedIdToken = tokens.id_token || undefined;
    }
    if (!verifiedIdToken) {
      throw new AppError(400, 'VALIDATION_ERROR', 'GOOGLE_TOKEN_REQUIRED');
    }

    const ticket = await googleClient.verifyIdToken({
      idToken: verifiedIdToken,
      audience: env.googleOAuth.clientId,
    });
    const payload = ticket.getPayload();
    if (!payload || !payload.email) {
      throw new AppError(401, 'UNAUTHORIZED', 'INVALID_GOOGLE_TOKEN');
    }

    const email = payload.email.toLowerCase();
    let user = await User.findOne({ $or: [{ googleId: payload.sub }, { email }] });

    if (!user) {
      user = await User.create({
        name: payload.name || email.split('@')[0],
        email,
        googleId: payload.sub,
        avatarUrl: payload.picture,
        authProvider: 'google',
        role: 'customer',
        preferredLanguage: env.defaultLanguage,
        referralCode: `TW-${generateRandomToken(3).toUpperCase()}`,
        privacyConsent: {
          privacyPolicyAccepted: true,
          cookieConsentAccepted: true,
          marketingOptIn: false,
          consentedAt: new Date(),
        },
        lastLoginAt: new Date(),
        lastLoginIp: req.ip,
      });
    } else {
      if (!user.googleId) user.googleId = payload.sub;
      if (!user.avatarUrl && payload.picture) user.avatarUrl = payload.picture;
      user.lastLoginAt = new Date();
      user.lastLoginIp = req.ip;
      await user.save();
    }

    const tokens = issueTokenPair({ _id: user._id, role: user.role });
    await registerLoginSession(user._id, tokens.jti, req);
    await claimGuestOrdersForUser(user);
    setAuthCookies(res, tokens.accessToken, tokens.refreshToken);

    res.json({
      success: true,
      data: {
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          avatarUrl: user.avatarUrl,
          role: user.role,
          preferredLanguage: user.preferredLanguage,
        },
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
      },
    });
  })
);

authRouter.post(
  '/refresh',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const refreshToken = req.body?.refreshToken || req.cookies?.tw_refresh_token;
    if (!refreshToken || typeof refreshToken !== 'string') {
      throw new AppError(401, 'UNAUTHORIZED', 'REFRESH_TOKEN_MISSING');
    }

    let decoded: { sub: string; role: UserRole; jti: string; type: string };
    try {
      decoded = jwt.verify(refreshToken, env.jwt.refreshSecret) as typeof decoded;
    } catch {
      throw new AppError(401, 'UNAUTHORIZED', 'INVALID_REFRESH_TOKEN');
    }

    if (decoded.type !== 'refresh') {
      throw new AppError(401, 'UNAUTHORIZED', 'INVALID_REFRESH_TOKEN');
    }

    const user = await User.findById(decoded.sub).select('role isActive isDeleted').lean();
    if (!user || !user.isActive || user.isDeleted) {
      throw new AppError(401, 'UNAUTHORIZED', 'USER_INACTIVE');
    }

    // Revoke previous jti
    await Promise.all([
      cacheSet(`revoked_jti:${decoded.jti}`, true, 900),
      UserSession.updateOne({ jti: decoded.jti }, { $set: { isRevoked: true } }),
    ]);
    const tokens = issueTokenPair({ _id: user._id, role: user.role as UserRole });
    await registerLoginSession(user._id, tokens.jti, req);
    setAuthCookies(res, tokens.accessToken, tokens.refreshToken);

    res.json({
      success: true,
      data: { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken },
    });
  })
);

authRouter.post(
  '/logout',
  requireAuth,
  asyncHandler(async (req, res) => {
    const token =
      req.headers.authorization?.replace('Bearer ', '').trim() || req.cookies?.tw_access_token;
    if (token) {
      try {
        const decoded = jwt.decode(token) as { jti?: string } | null;
        if (decoded?.jti) {
          await Promise.all([
            cacheSet(`revoked_jti:${decoded.jti}`, true, 3600),
            UserSession.updateOne({ jti: decoded.jti }, { $set: { isRevoked: true } }),
          ]);
        }
      } catch {
        // ignore
      }
    }

    if (req.auth && STAFF_ROLES.includes(req.auth.role)) {
      await recordAuditLog({
        req,
        action: 'staff_logout',
        resource: 'auth',
        resourceId: req.auth.userId,
      });
    }

    res.clearCookie('tw_access_token');
    res.clearCookie('tw_refresh_token');
    res.json({ success: true, message: 'Logged out successfully' });
  })
);

authRouter.post(
  '/change-password',
  requireDatabase,
  requireAuth,
  validateBody(
    z.object({
      currentPassword: z.string().min(1),
      newPassword: z.string().min(8).max(128),
    })
  ),
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.auth!.userId).select('+passwordHash isProtectedSuperAdmin role');
    if (!user) throw new AppError(404, 'NOT_FOUND', 'USER_NOT_FOUND');

    if (user.isProtectedSuperAdmin) {
      throw new AppError(403, 'SUPER_ADMIN_PROTECTED', 'SUPER_ADMIN_ENV_ONLY');
    }

    if (user.passwordHash && !verifyPassword(req.body.currentPassword, user.passwordHash)) {
      throw new AppError(400, 'INVALID_CREDENTIALS', 'WRONG_CURRENT_PASSWORD');
    }

    user.passwordHash = hashPassword(req.body.newPassword);
    await user.save();

    res.json({ success: true, message: 'Password updated successfully' });
  })
);

// Emergency Super Admin Recovery using .env SUPER_ADMIN_RECOVERY_KEY
authRouter.post(
  '/super-admin/emergency-recovery',
  createRateLimiter('adminLogin'),
  requireDatabase,
  validateBody(
    z.object({
      recoveryKey: z.string().min(16),
      email: z.string().email(),
    })
  ),
  asyncHandler(async (req, res) => {
    if (!env.superAdmin.recoveryKey || req.body.recoveryKey !== env.superAdmin.recoveryKey) {
      throw new AppError(403, 'FORBIDDEN', 'INVALID_RECOVERY_KEY');
    }
    const superAdmin = await User.findOne({
      email: req.body.email.toLowerCase(),
      isProtectedSuperAdmin: true,
    });
    if (!superAdmin) throw new AppError(404, 'NOT_FOUND', 'SUPER_ADMIN_NOT_FOUND');

    superAdmin.isActive = true;
    superAdmin.isDeleted = false;
    superAdmin.failedLoginAttempts = 0;
    superAdmin.lockUntil = undefined;
    await superAdmin.save();

    await recordAuditLog({
      req,
      actorId: String(superAdmin._id),
      actorEmail: superAdmin.email,
      actorRole: 'super_admin',
      action: 'super_admin_emergency_recovery',
      resource: 'auth',
    });

    const tokens = issueTokenPair({ _id: superAdmin._id, role: 'super_admin' });
    await registerLoginSession(superAdmin._id, tokens.jti, req);
    res.json({ success: true, data: { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken } });
  })
);

// --- 181. Active Login Session & Device Management ---
authRouter.get(
  '/sessions',
  requireDatabase,
  requireAuth,
  asyncHandler(async (req, res) => {
    const sessions = await UserSession.find({
      userId: req.auth!.userId,
      isRevoked: false,
      expiresAt: { $gt: new Date() },
    })
      .sort({ lastActiveAt: -1 })
      .lean();
    res.json({
      success: true,
      data: sessions.map((s) => ({
        ...s,
        isCurrentSession: s.jti === req.auth!.jti,
      })),
    });
  })
);

authRouter.delete(
  '/sessions/:jti',
  requireDatabase,
  requireAuth,
  asyncHandler(async (req, res) => {
    const session = await UserSession.findOne({
      userId: req.auth!.userId,
      jti: req.params.jti,
    });
    if (!session) throw new AppError(404, 'Session not found', 'SESSION_NOT_FOUND');

    session.isRevoked = true;
    await session.save();
    await cacheSet(`revoked_jti:${session.jti}`, true, 30 * 86_400);
    await recordSecurityEvent({
      req,
      eventType: 'session_revoked',
      severity: 'low',
      details: { revokedJti: session.jti },
    });

    res.json({ success: true, message: 'Session revoked successfully' });
  })
);

authRouter.post(
  '/sessions/revoke-all',
  requireDatabase,
  requireAuth,
  asyncHandler(async (req, res) => {
    const filter: Record<string, unknown> = {
      userId: req.auth!.userId,
      isRevoked: false,
    };
    if (req.auth!.jti) {
      filter.jti = { $ne: req.auth!.jti };
    }
    const others = await UserSession.find(filter).select('jti').lean();
    if (others.length > 0) {
      await Promise.all([
        UserSession.updateMany(filter, { $set: { isRevoked: true } }),
        ...others.map((s) => cacheSet(`revoked_jti:${s.jti}`, true, 30 * 86_400)),
      ]);
      await recordSecurityEvent({
        req,
        eventType: 'session_revoked',
        severity: 'low',
        details: { revokedCount: others.length },
      });
    }
    res.json({ success: true, data: { revokedCount: others.length } });
  })
);

// --- 182. Admin & Staff TOTP 2FA ---
authRouter.post(
  '/admin/2fa/setup',
  requireDatabase,
  requireAuth,
  asyncHandler(async (req, res) => {
    if (!STAFF_ROLES.includes(req.auth!.role)) {
      throw new AppError(403, 'FORBIDDEN', 'STAFF_ONLY');
    }
    const user = await User.findById(req.auth!.userId).select('email name mfaEnabled');
    if (!user) throw new AppError(404, 'NOT_FOUND', 'USER_NOT_FOUND');

    const secret = generateTotpSecret();
    user.mfaSecretEncrypted = encryptSecret(secret);
    await user.save();

    const otpAuthUri = buildOtpAuthUri({
      secret,
      accountName: user.email || user.name,
      issuer: env.appName,
    });

    res.json({
      success: true,
      data: {
        otpAuthUri,
        manualEntryKey: secret,
        mfaEnabled: user.mfaEnabled,
      },
    });
  })
);

authRouter.post(
  '/admin/2fa/enable',
  requireDatabase,
  requireAuth,
  validateBody(z.object({ code: z.string().min(6).max(8) })),
  asyncHandler(async (req, res) => {
    if (!STAFF_ROLES.includes(req.auth!.role)) {
      throw new AppError(403, 'FORBIDDEN', 'STAFF_ONLY');
    }
    const user = await User.findById(req.auth!.userId).select('+mfaSecretEncrypted');
    if (!user || !user.mfaSecretEncrypted) {
      throw new AppError(400, 'Run 2FA setup first before enabling.', 'MFA_SETUP_REQUIRED');
    }
    const secret = decryptSecret(user.mfaSecretEncrypted);
    if (!secret || !verifyTotpToken(secret, req.body.code)) {
      throw new AppError(400, 'Invalid authenticator code.', 'INVALID_2FA_CODE');
    }
    user.mfaEnabled = true;
    await user.save();
    await recordAuditLog({ req, action: 'admin_2fa_enabled', resource: 'auth', resourceId: String(user._id) });
    res.json({ success: true, data: { mfaEnabled: true } });
  })
);

authRouter.post(
  '/admin/2fa/disable',
  requireDatabase,
  requireAuth,
  validateBody(z.object({ password: z.string().min(1), code: z.string().min(6).max(8) })),
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.auth!.userId).select('+passwordHash +mfaSecretEncrypted');
    if (!user || !user.passwordHash || !verifyPassword(req.body.password, user.passwordHash)) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'INVALID_CREDENTIALS');
    }
    const secret = user.mfaSecretEncrypted ? decryptSecret(user.mfaSecretEncrypted) : '';
    if (user.mfaEnabled && (!secret || !verifyTotpToken(secret, req.body.code))) {
      throw new AppError(401, 'Invalid two-factor authentication code.', 'INVALID_2FA_CODE');
    }
    user.mfaEnabled = false;
    user.mfaSecretEncrypted = undefined;
    await user.save();
    await recordAuditLog({ req, action: 'admin_2fa_disabled', resource: 'auth', resourceId: String(user._id) });
    res.json({ success: true, data: { mfaEnabled: false } });
  })
);

// --- 183. Sensitive Action Re-Authentication Confirmation ---
authRouter.post(
  '/confirm-sensitive-action',
  requireDatabase,
  requireAuth,
  validateBody(
    z.object({
      password: z.string().min(1),
      scope: z.string().max(80).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.auth!.userId).select('+passwordHash');
    if (!user || !user.passwordHash || !verifyPassword(req.body.password, user.passwordHash)) {
      await recordSecurityEvent({
        req,
        eventType: 'unauthorized_access',
        severity: 'medium',
        details: { action: 'sensitive_action_confirm_failed' },
      });
      throw new AppError(401, 'INVALID_CREDENTIALS', 'INVALID_CREDENTIALS');
    }

    const scope = req.body.scope || '*';
    const sensitiveActionToken = signSensitiveActionToken(req.auth!.userId, scope);
    await recordSecurityEvent({
      req,
      eventType: 'sensitive_action_confirmed',
      severity: 'low',
      details: { scope },
    });

    res.json({
      success: true,
      data: {
        sensitiveActionToken,
        scope,
        expiresInSeconds: 300,
      },
    });
  })
);

