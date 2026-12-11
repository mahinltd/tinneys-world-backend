import { Router } from 'express';
import { z } from 'zod';
import { PERMISSIONS } from '../../config/roles';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { AppError, asyncHandler } from '../../middleware/errorHandler';
import { requireDatabase, validateBody } from '../../middleware/validate';
import { LoyaltyLedger } from '../../models/Marketing';
import { Order } from '../../models/Order';
import { User } from '../../models/User';
import { buildPagination } from '../../utils/slug';

export const usersRouter = Router();

usersRouter.get(
  '/me',
  requireDatabase,
  requireAuth,
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.auth!.userId).select('-passwordHash -mfaSecretEncrypted').lean();
    if (!user) throw new AppError(404, 'NOT_FOUND', 'USER_NOT_FOUND');
    res.json({ success: true, data: user });
  })
);

usersRouter.patch(
  '/me',
  requireDatabase,
  requireAuth,
  validateBody(
    z.object({
      name: z.string().min(2).max(120).optional(),
      mobile: z.string().min(10).max(20).optional(),
      preferredLanguage: z.enum(['bn', 'en']).optional(),
      avatarUrl: z.string().url().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const updated = await User.findByIdAndUpdate(
      req.auth!.userId,
      { $set: req.body },
      { new: true }
    ).select('-passwordHash -mfaSecretEncrypted');
    res.json({ success: true, data: updated });
  })
);

// Saved Addresses CRUD (Section 23)
const savedAddressSchema = z.object({
  label: z.enum(['home', 'office', 'other']).default('home'),
  isDefault: z.boolean().default(false),
  recipientName: z.string().min(2).max(120),
  mobile: z.string().min(10).max(20),
  division: z.string().min(2),
  district: z.string().min(2),
  upazila: z.string().min(2),
  unionOrWard: z.string().optional(),
  postOffice: z.string().optional(),
  villageOrArea: z.string().optional(),
  houseOrRoad: z.string().optional(),
  fullAddress: z.string().min(5).max(500),
});

usersRouter.post(
  '/me/addresses',
  requireDatabase,
  requireAuth,
  validateBody(savedAddressSchema),
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.auth!.userId);
    if (!user) throw new AppError(404, 'NOT_FOUND', 'USER_NOT_FOUND');
    if (req.body.isDefault) {
      user.savedAddresses.forEach((a) => {
        a.isDefault = false;
      });
    }
    user.savedAddresses.push(req.body);
    await user.save();
    res.status(201).json({ success: true, data: user.savedAddresses });
  })
);

usersRouter.patch(
  '/me/addresses/:addressId',
  requireDatabase,
  requireAuth,
  validateBody(savedAddressSchema.partial()),
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.auth!.userId);
    if (!user) throw new AppError(404, 'NOT_FOUND', 'USER_NOT_FOUND');
    const addr = user.savedAddresses.find((a) => String(a._id) === req.params.addressId);
    if (!addr) throw new AppError(404, 'NOT_FOUND', 'ADDRESS_NOT_FOUND');

    if (req.body.isDefault) {
      user.savedAddresses.forEach((a) => {
        a.isDefault = false;
      });
    }
    Object.assign(addr, req.body);
    await user.save();
    res.json({ success: true, data: user.savedAddresses });
  })
);

usersRouter.delete(
  '/me/addresses/:addressId',
  requireDatabase,
  requireAuth,
  asyncHandler(async (req, res) => {
    await User.updateOne(
      { _id: req.auth!.userId },
      { $pull: { savedAddresses: { _id: req.params.addressId } } }
    );
    res.json({ success: true, message: 'Address removed' });
  })
);

// FCM Push Device Token Registration
usersRouter.post(
  '/me/fcm-token',
  requireDatabase,
  requireAuth,
  validateBody(z.object({ token: z.string().min(10) })),
  asyncHandler(async (req, res) => {
    await User.updateOne(
      { _id: req.auth!.userId },
      { $addToSet: { fcmTokens: req.body.token } }
    );
    res.json({ success: true, message: 'Push token registered' });
  })
);

// Privacy, Consent, Data Export & Deletion Request (Section 82)
usersRouter.patch(
  '/me/privacy-consent',
  requireDatabase,
  requireAuth,
  validateBody(
    z.object({
      privacyPolicyAccepted: z.boolean().optional(),
      cookieConsentAccepted: z.boolean().optional(),
      marketingOptIn: z.boolean().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const user = await User.findByIdAndUpdate(
      req.auth!.userId,
      {
        $set: {
          'privacyConsent.privacyPolicyAccepted': req.body.privacyPolicyAccepted ?? true,
          'privacyConsent.cookieConsentAccepted': req.body.cookieConsentAccepted ?? true,
          'privacyConsent.marketingOptIn': req.body.marketingOptIn ?? false,
          'privacyConsent.consentedAt': new Date(),
        },
      },
      { new: true }
    ).select('privacyConsent');
    res.json({ success: true, data: user?.privacyConsent });
  })
);

usersRouter.get(
  '/me/data-export',
  requireDatabase,
  requireAuth,
  asyncHandler(async (req, res) => {
    const [profile, orders] = await Promise.all([
      User.findById(req.auth!.userId).select('-passwordHash -mfaSecretEncrypted').lean(),
      Order.find({ userId: req.auth!.userId }).lean(),
    ]);
    res.json({
      success: true,
      exportedAt: new Date().toISOString(),
      data: { profile, orders },
    });
  })
);

usersRouter.post(
  '/me/deletion-request',
  requireDatabase,
  requireAuth,
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.auth!.userId).select('isProtectedSuperAdmin role');
    if (!user) throw new AppError(404, 'NOT_FOUND', 'USER_NOT_FOUND');
    if (user.isProtectedSuperAdmin || user.role === 'super_admin') {
      throw new AppError(403, 'SUPER_ADMIN_PROTECTED', 'SUPER_ADMIN_PROTECTED');
    }
    user.deletionRequestedAt = new Date();
    await user.save();
    res.json({ success: true, message: 'Account deletion request recorded' });
  })
);

// Guest-to-Account Order Claiming (Section 132)
usersRouter.post(
  '/me/claim-guest-orders',
  requireDatabase,
  requireAuth,
  validateBody(
    z.object({
      orderNumbers: z.array(z.string()).optional(),
      mobile: z.string().min(10).max(20).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.auth!.userId).select('mobile email').lean();
    if (!user) throw new AppError(404, 'NOT_FOUND', 'USER_NOT_FOUND');

    const matchOr: Array<Record<string, unknown>> = [];
    if (user.mobile) matchOr.push({ 'customer.mobile': user.mobile });
    if (user.email) matchOr.push({ 'customer.email': user.email.toLowerCase() });
    if (req.body.mobile) matchOr.push({ 'customer.mobile': req.body.mobile.trim() });

    if (matchOr.length === 0) {
      return res.json({ success: true, data: { claimedCount: 0 } });
    }

    const filter: Record<string, unknown> = {
      isGuest: true,
      $or: matchOr,
    };
    if (req.body.orderNumbers?.length) {
      filter.orderNumber = { $in: req.body.orderNumbers };
    }

    const result = await Order.updateMany(filter, {
      $set: { userId: req.auth!.userId, isGuest: false },
    });

    res.json({ success: true, data: { claimedCount: result.modifiedCount || 0 } });
  })
);

// Loyalty & Referral (Section 57)
usersRouter.get(
  '/me/loyalty',
  requireDatabase,
  requireAuth,
  asyncHandler(async (req, res) => {
    const [user, ledger] = await Promise.all([
      User.findById(req.auth!.userId).select('loyaltyPoints membershipLevel referralCode').lean(),
      LoyaltyLedger.find({ userId: req.auth!.userId }).sort({ createdAt: -1 }).limit(50).lean(),
    ]);
    res.json({ success: true, data: { summary: user, history: ledger } });
  })
);

// Admin Customer Management & Segmentation (Section 58)
usersRouter.get(
  '/admin/customers',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CUSTOMERS_READ),
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = buildPagination(req.query.page, req.query.limit);
    const filter: Record<string, unknown> = { role: 'customer', isDeleted: false };
    if (req.query.segment) filter.segment = String(req.query.segment);
    if (req.query.q) {
      const rx = new RegExp(String(req.query.q), 'i');
      filter.$or = [{ name: rx }, { email: rx }, { mobile: rx }];
    }

    const [customers, total] = await Promise.all([
      User.find(filter)
        .select('-passwordHash -mfaSecretEncrypted')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      User.countDocuments(filter),
    ]);

    res.json({ success: true, data: customers, pagination: { page, limit, total } });
  })
);

usersRouter.patch(
  '/admin/customers/:id/segment',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CUSTOMERS_MANAGE),
  validateBody(
    z.object({
      segment: z.enum(['new', 'returning', 'regular', 'high_value', 'inactive', 'frequent_buyer']),
      isActive: z.boolean().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const updated = await User.findOneAndUpdate(
      { _id: req.params.id, role: 'customer' },
      { $set: req.body },
      { new: true }
    ).select('-passwordHash');
    if (!updated) throw new AppError(404, 'NOT_FOUND', 'CUSTOMER_NOT_FOUND');
    res.json({ success: true, data: updated });
  })
);
