import { Router } from 'express';
import { z } from 'zod';
import { PERMISSIONS } from '../../config/roles';
import { runAbandonedCartSweep } from '../../infrastructure/queue/worker';
import { optionalAuth, requireAuth, requirePermission } from '../../middleware/auth';
import { AppError, asyncHandler } from '../../middleware/errorHandler';
import { createRateLimiter } from '../../middleware/rateLimit';
import { requireDatabase, validateBody } from '../../middleware/validate';
import {
  Campaign,
  ComboBundle,
  Coupon,
  FlashSale,
  FreeDeliveryRule,
  GiftCard,
  Offer,
} from '../../models/Marketing';
import { PromoPopup } from '../../models/Operations';
import { Order } from '../../models/Order';
import { toSlug } from '../../utils/slug';
import { recordAuditLog } from '../shared/auditAndNotify';

export const marketingRouter = Router();

// --- Campaigns & Landing Page Builder (Sections 13-14) ---
marketingRouter.get(
  '/campaigns',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const activeOnly = req.query.activeOnly !== 'false';
    const filter = activeOnly ? { isActive: true } : {};
    const campaigns = await Campaign.find(filter).sort({ startDate: -1 }).lean();
    res.json({ success: true, data: campaigns });
  })
);

marketingRouter.get(
  '/campaigns/:slug',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const campaign = await Campaign.findOne({ slug: req.params.slug.toLowerCase() })
      .populate('productIds', 'name slug regularPrice discountPrice images labels stock')
      .populate('categoryIds', 'name slug imageUrl')
      .lean();
    if (!campaign) throw new AppError(404, 'NOT_FOUND', 'CAMPAIGN_NOT_FOUND');
    res.json({ success: true, data: campaign });
  })
);

marketingRouter.post(
  '/campaigns',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.MARKETING_MANAGE),
  validateBody(
    z.object({
      name: z.object({ bn: z.string().min(1), en: z.string().min(1) }),
      slug: z.string().optional(),
      description: z.object({ bn: z.string().optional(), en: z.string().optional() }).optional(),
      bannerUrl: z.string().optional(),
      mobileBannerUrl: z.string().optional(),
      logoUrl: z.string().optional(),
      startDate: z.string(),
      endDate: z.string(),
      productIds: z.array(z.string()).optional(),
      categoryIds: z.array(z.string()).optional(),
      brandIds: z.array(z.string()).optional(),
      targetSegments: z.array(z.string()).optional(),
      discountPercent: z.number().min(0).max(100).optional(),
      couponCode: z.string().optional(),
      freeDelivery: z.boolean().optional(),
      isActive: z.boolean().optional(),
      landingPageBlocks: z.array(z.record(z.string(), z.unknown())).optional(),
      seo: z.record(z.string(), z.unknown()).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const slug = req.body.slug ? toSlug(req.body.slug) : toSlug(req.body.name.en);
    const campaign = await Campaign.create({
      ...req.body,
      slug,
      startDate: new Date(req.body.startDate),
      endDate: new Date(req.body.endDate),
    });
    await recordAuditLog({ req, action: 'campaign_created', resource: 'campaign', resourceId: String(campaign._id) });
    res.status(201).json({ success: true, data: campaign });
  })
);

marketingRouter.patch(
  '/campaigns/:id',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.MARKETING_MANAGE),
  asyncHandler(async (req, res) => {
    const updated = await Campaign.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true });
    if (!updated) throw new AppError(404, 'NOT_FOUND', 'CAMPAIGN_NOT_FOUND');
    res.json({ success: true, data: updated });
  })
);

// Campaign Visit Tracking & Performance Report (Section 149)
marketingRouter.post(
  '/campaigns/:slug/visit',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const campaign = await Campaign.findOneAndUpdate(
      { slug: req.params.slug.toLowerCase() },
      { $inc: { 'metrics.visits': 1 } },
      { new: true }
    ).select('slug metrics');
    if (!campaign) throw new AppError(404, 'NOT_FOUND', 'CAMPAIGN_NOT_FOUND');
    res.json({ success: true, data: campaign });
  })
);

marketingRouter.get(
  '/admin/campaigns/:id/performance',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.MARKETING_MANAGE),
  asyncHandler(async (req, res) => {
    const campaign = await Campaign.findById(req.params.id).lean();
    if (!campaign) throw new AppError(404, 'NOT_FOUND', 'CAMPAIGN_NOT_FOUND');

    const [utmStats, couponStats] = await Promise.all([
      Order.aggregate([
        { $match: { 'utm.campaign': campaign.slug, status: { $ne: 'cancelled' } } },
        {
          $group: {
            _id: null,
            ordersCount: { $sum: 1 },
            revenue: { $sum: '$pricing.totalAmount' },
            avgOrderValue: { $avg: '$pricing.totalAmount' },
          },
        },
      ]),
      campaign.couponCode
        ? Order.aggregate([
            { $match: { 'pricing.couponCode': campaign.couponCode.toUpperCase(), status: { $ne: 'cancelled' } } },
            {
              $group: {
                _id: null,
                couponOrders: { $sum: 1 },
                couponRevenue: { $sum: '$pricing.totalAmount' },
              },
            },
          ])
        : Promise.resolve([]),
    ]);

    const visits = campaign.metrics?.visits || 0;
    const attributedOrders = utmStats[0]?.ordersCount || campaign.metrics?.ordersCount || 0;
    const attributedRevenue = utmStats[0]?.revenue || campaign.metrics?.revenue || 0;
    const conversionRatePercent = visits > 0 ? Math.round((attributedOrders / visits) * 1000) / 10 : 0;

    res.json({
      success: true,
      data: {
        campaignId: campaign._id,
        slug: campaign.slug,
        visits,
        ordersCount: attributedOrders,
        revenue: attributedRevenue,
        avgOrderValue: Math.round((utmStats[0]?.avgOrderValue || 0) * 100) / 100,
        conversionRatePercent,
        couponUsage: couponStats[0] || { couponOrders: 0, couponRevenue: 0 },
      },
    });
  })
);

// --- Discount & Offer Engine (Section 15 - all 16 types) ---
marketingRouter.get(
  '/offers',
  requireDatabase,
  asyncHandler(async (_req, res) => {
    const offers = await Offer.find({ isActive: true }).sort({ priority: 1 }).lean();
    res.json({ success: true, data: offers });
  })
);

marketingRouter.post(
  '/offers',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.MARKETING_MANAGE),
  validateBody(
    z.object({
      name: z.string().min(2),
      type: z.enum([
        'percentage',
        'fixed',
        'bogo',
        'buy_x_get_y',
        'buy_more_save_more',
        'bundle',
        'combo',
        'category',
        'brand',
        'product',
        'min_order',
        'first_order',
        'returning_customer',
        'limited_time',
        'flash_sale',
        'free_delivery',
      ]),
      priority: z.number().int().default(10),
      stackable: z.boolean().default(false),
      discountMode: z.enum(['percentage', 'fixed']).default('percentage'),
      discountValue: z.number().min(0).default(0),
      buyQty: z.number().int().optional(),
      getQty: z.number().int().optional(),
      tiers: z.array(z.object({ minQty: z.number().int(), discountPercent: z.number() })).optional(),
      minPurchase: z.number().optional(),
      maxDiscount: z.number().optional(),
      usageLimit: z.number().int().optional(),
      perCustomerLimit: z.number().int().optional(),
      productIds: z.array(z.string()).optional(),
      categoryIds: z.array(z.string()).optional(),
      brandIds: z.array(z.string()).optional(),
      targetSegments: z.array(z.string()).optional(),
      requiresCoupon: z.boolean().optional(),
      startDate: z.string(),
      endDate: z.string(),
      isActive: z.boolean().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const offer = await Offer.create({
      ...req.body,
      startDate: new Date(req.body.startDate),
      endDate: new Date(req.body.endDate),
    });
    res.status(201).json({ success: true, data: offer });
  })
);

// --- Coupons (Section 16) ---
marketingRouter.get(
  '/coupons',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.MARKETING_MANAGE),
  asyncHandler(async (_req, res) => {
    const coupons = await Coupon.find().sort({ createdAt: -1 }).lean();
    res.json({ success: true, data: coupons });
  })
);

marketingRouter.post(
  '/coupons',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.MARKETING_MANAGE),
  validateBody(
    z.object({
      code: z.string().min(2).max(40),
      type: z.enum(['percentage', 'fixed', 'free_shipping', 'first_order', 'category', 'product']),
      discountValue: z.number().min(0).default(0),
      minPurchase: z.number().min(0).optional(),
      maxDiscount: z.number().min(0).optional(),
      categoryIds: z.array(z.string()).optional(),
      productIds: z.array(z.string()).optional(),
      targetSegments: z.array(z.string()).optional(),
      usageLimit: z.number().int().optional(),
      perCustomerLimit: z.number().int().optional(),
      expiresAt: z.string(),
      isActive: z.boolean().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const coupon = await Coupon.create({
      ...req.body,
      code: req.body.code.trim().toUpperCase(),
      expiresAt: new Date(req.body.expiresAt),
    });
    res.status(201).json({ success: true, data: coupon });
  })
);

marketingRouter.post(
  '/coupons/validate',
  createRateLimiter('coupon'),
  requireDatabase,
  validateBody(z.object({ code: z.string(), subtotal: z.number().min(0) })),
  asyncHandler(async (req, res) => {
    const coupon = await Coupon.findOne({
      code: req.body.code.trim().toUpperCase(),
      isActive: true,
      expiresAt: { $gt: new Date() },
    }).lean();
    if (!coupon) throw new AppError(400, 'COUPON_INVALID', 'COUPON_INVALID');
    if (coupon.minPurchase && req.body.subtotal < coupon.minPurchase) {
      throw new AppError(400, 'COUPON_INVALID', 'COUPON_MIN_PURCHASE_NOT_MET');
    }
    res.json({ success: true, data: coupon });
  })
);

// --- Flash Sales w/ Atomic Reservation (Section 17) ---
marketingRouter.get(
  '/flash-sales',
  requireDatabase,
  asyncHandler(async (_req, res) => {
    const now = new Date();
    const sales = await FlashSale.find({
      isActive: true,
      startTime: { $lte: now },
      endTime: { $gte: now },
    })
      .populate('items.productId', 'name slug images regularPrice stock')
      .lean();
    res.json({ success: true, data: sales });
  })
);

marketingRouter.post(
  '/flash-sales',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.MARKETING_MANAGE),
  validateBody(
    z.object({
      title: z.object({ bn: z.string(), en: z.string() }),
      slug: z.string().optional(),
      bannerUrl: z.string().optional(),
      startTime: z.string(),
      endTime: z.string(),
      isActive: z.boolean().optional(),
      items: z.array(
        z.object({
          productId: z.string(),
          specialPrice: z.number().min(0),
          stockLimit: z.number().int().min(1),
          purchaseLimitPerCustomer: z.number().int().min(1).default(2),
        })
      ),
    })
  ),
  asyncHandler(async (req, res) => {
    const slug = req.body.slug ? toSlug(req.body.slug) : toSlug(req.body.title.en);
    const fs = await FlashSale.create({
      ...req.body,
      slug,
      startTime: new Date(req.body.startTime),
      endTime: new Date(req.body.endTime),
    });
    res.status(201).json({ success: true, data: fs });
  })
);

// --- Combo & Bundles (Section 19) ---
marketingRouter.get(
  '/combos',
  requireDatabase,
  asyncHandler(async (_req, res) => {
    const combos = await ComboBundle.find({ isActive: true })
      .populate('items.productId', 'name slug regularPrice images stock')
      .lean();
    res.json({ success: true, data: combos });
  })
);

marketingRouter.post(
  '/combos',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.MARKETING_MANAGE),
  validateBody(
    z.object({
      name: z.object({ bn: z.string(), en: z.string() }),
      slug: z.string().optional(),
      description: z.object({ bn: z.string().optional(), en: z.string().optional() }).optional(),
      imageUrl: z.string().optional(),
      isCustomCombo: z.boolean().optional(),
      items: z.array(z.object({ productId: z.string(), quantity: z.number().int().min(1) })),
      regularTotalPrice: z.number().min(0),
      comboPrice: z.number().min(0),
      stockLimit: z.number().int().min(1).optional(),
      startDate: z.string().optional(),
      endDate: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const slug = req.body.slug ? toSlug(req.body.slug) : toSlug(req.body.name.en);
    const combo = await ComboBundle.create({ ...req.body, slug });
    res.status(201).json({ success: true, data: combo });
  })
);

// --- Free Delivery Rules (Section 18) ---
marketingRouter.get(
  '/free-delivery-rules',
  requireDatabase,
  asyncHandler(async (_req, res) => {
    const rules = await FreeDeliveryRule.find({ isActive: true }).lean();
    res.json({ success: true, data: rules });
  })
);

marketingRouter.post(
  '/free-delivery-rules',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.MARKETING_MANAGE),
  asyncHandler(async (req, res) => {
    const rule = await FreeDeliveryRule.create(req.body);
    res.status(201).json({ success: true, data: rule });
  })
);

// --- Gift Cards ---
marketingRouter.post(
  '/gift-cards',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.MARKETING_MANAGE),
  validateBody(
    z.object({
      code: z.string().min(4),
      initialAmount: z.number().min(1),
      assignedUserId: z.string().optional(),
      expiresAt: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const gc = await GiftCard.create({
      ...req.body,
      code: req.body.code.trim().toUpperCase(),
      balanceAmount: req.body.initialAmount,
      expiresAt: req.body.expiresAt ? new Date(req.body.expiresAt) : undefined,
    });
    res.status(201).json({ success: true, data: gc });
  })
);

marketingRouter.post(
  '/gift-cards/validate',
  createRateLimiter('coupon'),
  requireDatabase,
  optionalAuth,
  validateBody(z.object({ code: z.string().min(4).max(50) })),
  asyncHandler(async (req, res) => {
    const gc = await GiftCard.findOne({
      code: req.body.code.trim().toUpperCase(),
      isActive: true,
    }).lean();
    if (!gc || gc.balanceAmount <= 0) {
      throw new AppError(400, 'GIFT_CARD_INVALID', 'GIFT_CARD_INVALID');
    }
    if (gc.expiresAt && gc.expiresAt <= new Date()) {
      throw new AppError(400, 'GIFT_CARD_EXPIRED', 'GIFT_CARD_EXPIRED');
    }
    if (gc.assignedUserId && String(gc.assignedUserId) !== req.auth?.userId) {
      throw new AppError(403, 'FORBIDDEN', 'GIFT_CARD_NOT_ASSIGNED_TO_USER');
    }
    res.json({
      success: true,
      data: {
        code: gc.code,
        balanceAmount: gc.balanceAmount,
        expiresAt: gc.expiresAt,
      },
    });
  })
);

// --- Trigger Abandoned Cart Sweep (Section 51) ---
marketingRouter.post(
  '/abandoned-carts/sweep',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.MARKETING_MANAGE),
  asyncHandler(async (_req, res) => {
    const sent = await runAbandonedCartSweep();
    res.json({ success: true, data: { remindersSent: sent } });
  })
);

// --- Promotional Popup Management (Section 150) ---
marketingRouter.get(
  '/popups/active',
  requireDatabase,
  optionalAuth,
  asyncHandler(async (req, res) => {
    const page = typeof req.query.page === 'string' ? req.query.page : 'home';
    const segment = typeof req.query.segment === 'string' ? req.query.segment : undefined;
    const now = new Date();
    const popups = await PromoPopup.find({
      isActive: true,
      startDate: { $lte: now },
      endDate: { $gte: now },
      targetPages: { $in: ['all', page] },
    }).lean();

    const filtered = segment
      ? popups.filter((p) => !p.targetSegments?.length || p.targetSegments.includes(segment))
      : popups;
    res.json({ success: true, data: filtered });
  })
);

marketingRouter.get(
  '/admin/popups',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.MARKETING_MANAGE),
  asyncHandler(async (_req, res) => {
    const popups = await PromoPopup.find().sort({ createdAt: -1 }).lean();
    res.json({ success: true, data: popups });
  })
);

marketingRouter.post(
  '/admin/popups',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.MARKETING_MANAGE),
  validateBody(
    z.object({
      title: z.object({ bn: z.string(), en: z.string() }),
      body: z.object({ bn: z.string().optional(), en: z.string().optional() }).optional(),
      imageUrl: z.string().optional(),
      ctaText: z.object({ bn: z.string().optional(), en: z.string().optional() }).optional(),
      ctaUrl: z.string().optional(),
      couponCode: z.string().optional(),
      targetPages: z.array(z.string()).default(['all']),
      targetSegments: z.array(z.string()).default([]),
      delaySeconds: z.number().int().min(0).default(3),
      frequencyCapHours: z.number().int().min(0).default(24),
      startDate: z.string(),
      endDate: z.string(),
      isActive: z.boolean().default(true),
    })
  ),
  asyncHandler(async (req, res) => {
    const popup = await PromoPopup.create({
      ...req.body,
      startDate: new Date(req.body.startDate),
      endDate: new Date(req.body.endDate),
    });
    res.status(201).json({ success: true, data: popup });
  })
);

marketingRouter.patch(
  '/admin/popups/:id',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.MARKETING_MANAGE),
  asyncHandler(async (req, res) => {
    const updated = await PromoPopup.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true });
    if (!updated) throw new AppError(404, 'NOT_FOUND', 'POPUP_NOT_FOUND');
    res.json({ success: true, data: updated });
  })
);

marketingRouter.delete(
  '/admin/popups/:id',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.MARKETING_MANAGE),
  asyncHandler(async (req, res) => {
    await PromoPopup.deleteOne({ _id: req.params.id });
    res.json({ success: true, message: 'Popup deleted' });
  })
);
