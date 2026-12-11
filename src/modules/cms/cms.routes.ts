import { Router } from 'express';
import type { Types } from 'mongoose';
import multer from 'multer';
import { z } from 'zod';
import { env } from '../../config/env';
import { PERMISSIONS } from '../../config/roles';
import { cacheGet, cacheInvalidatePrefix, cacheSet } from '../../infrastructure/redis/client';
import { deleteMediaAsset, uploadMediaBuffer } from '../../infrastructure/storage/storageAdapter';
import { optionalAuth, requireAuth, requirePermission } from '../../middleware/auth';
import { AppError, asyncHandler } from '../../middleware/errorHandler';
import { requireDatabase, validateBody } from '../../middleware/validate';
import { Category } from '../../models/Category';
import { CmsPage, FeatureFlag, HomepageSection, SiteConfig } from '../../models/Cms';
import { RecentlyViewed } from '../../models/CartWishlistAlert';
import { SiteConfigRevision } from '../../models/Operations';
import { Order } from '../../models/Order';
import { Product } from '../../models/Product';
import { toSlug } from '../../utils/slug';
import { recordAuditLog } from '../shared/auditAndNotify';

export const cmsRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.storage.maxUploadSizeMb * 1024 * 1024 },
});

// --- Public Storefront Bootstrap (Branding, Header/Footer, Dynamic Homepage Sections) ---
cmsRouter.get(
  '/bootstrap',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const device = req.query.device === 'mobile' ? 'mobile' : 'desktop';
    const cacheKey = `cms:bootstrap:${device}`;
    const cached = await cacheGet(cacheKey);
    if (cached) return res.json({ success: true, data: cached });

    const now = new Date();
    const [siteConfig, sections, featuredCategories, flags] = await Promise.all([
      SiteConfig.findOne({ key: 'default' }).lean(),
      HomepageSection.find({
        isEnabled: true,
        visibility: { $in: ['all', device] },
        $and: [
          { $or: [{ startDate: { $exists: false } }, { startDate: null }, { startDate: { $lte: now } }] },
          { $or: [{ endDate: { $exists: false } }, { endDate: null }, { endDate: { $gte: now } }] },
        ],
      })
        .populate('productIds', 'name slug regularPrice discountPrice images labels ratingAverage stock')
        .populate('categoryIds', 'name slug imageUrl')
        .sort({ displayOrder: 1 })
        .lean(),
      Category.find({ isActive: true, isFeatured: true }).sort({ displayOrder: 1 }).limit(12).lean(),
      FeatureFlag.find({ isEnabled: true }).select('key rolloutSegments').lean(),
    ]);

    const payload = {
      branding: siteConfig?.branding,
      header: siteConfig?.header,
      footer: siteConfig?.footer,
      businessRules: {
        defaultLanguage: siteConfig?.businessRules?.defaultLanguage || env.defaultLanguage,
        currency: siteConfig?.businessRules?.currency || env.defaults.currency,
        guestCheckoutEnabled: siteConfig?.businessRules?.guestCheckoutEnabled ?? true,
        otpVerificationEnabled: siteConfig?.businessRules?.otpVerificationEnabled ?? false,
        insideDhakaCharge: siteConfig?.businessRules?.insideDhakaCharge ?? env.defaults.insideDhakaCharge,
        outsideDhakaCharge: siteConfig?.businessRules?.outsideDhakaCharge ?? env.defaults.outsideDhakaCharge,
      },
      pixels: siteConfig?.pixels,
      seoDefaults: siteConfig?.seoDefaults,
      homepageSections: sections,
      featuredCategories,
      featureFlags: flags,
    };

    await cacheSet(cacheKey, payload, 120);
    res.json({ success: true, data: payload });
  })
);

// Personalized Homepage Feed (Section 136)
cmsRouter.get(
  '/homepage/personalized',
  requireDatabase,
  optionalAuth,
  asyncHandler(async (req, res) => {
    let preferredCategoryIds: Types.ObjectId[] = [];
    let recentlyViewedIds: Types.ObjectId[] = [];

    if (req.auth || req.cartSessionId) {
      const rv = await RecentlyViewed.findOne(
        req.auth ? { userId: req.auth.userId } : { sessionId: req.cartSessionId }
      )
        .select('productIds')
        .lean();
      recentlyViewedIds = rv?.productIds?.slice(0, 10) || [];
    }

    if (req.auth) {
      const orders = await Order.find({ userId: req.auth.userId })
        .sort({ createdAt: -1 })
        .limit(5)
        .select('items.productId')
        .lean();
      const orderedIds = orders.flatMap((o) => o.items.map((i) => i.productId));
      const allInterestIds = [...orderedIds, ...recentlyViewedIds];
      if (allInterestIds.length) {
        const interestProds = await Product.find({ _id: { $in: allInterestIds } })
          .select('categoryId')
          .lean();
        preferredCategoryIds = interestProds.map((p) => p.categoryId);
      }
    }

    const [recommended, recentlyViewed, trending] = await Promise.all([
      Product.find({
        isActive: true,
        visibility: 'public',
        ...(preferredCategoryIds.length ? { categoryId: { $in: preferredCategoryIds } } : {}),
      })
        .sort({ soldCount: -1, ratingAverage: -1 })
        .limit(12)
        .lean(),
      recentlyViewedIds.length
        ? Product.find({ _id: { $in: recentlyViewedIds }, isActive: true }).limit(10).lean()
        : Promise.resolve([]),
      Product.find({ isActive: true, visibility: 'public', labels: 'trending' })
        .sort({ viewCount: -1 })
        .limit(10)
        .lean(),
    ]);

    res.json({
      success: true,
      data: {
        personalizedForUser: Boolean(req.auth || recentlyViewedIds.length),
        recommended,
        recentlyViewed,
        trending,
      },
    });
  })
);

// --- Admin Branding, Header, Footer & Business Rules (Sections 44-45, 76) ---
cmsRouter.put(
  '/admin/site-config',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CMS_MANAGE),
  asyncHandler(async (req, res) => {
    const allowed = ['branding', 'header', 'footer', 'businessRules', 'seoDefaults', 'pixels'];
    const update: Record<string, unknown> = {};
    for (const k of allowed) {
      if (req.body[k] !== undefined) update[k] = req.body[k];
    }

    const current = await SiteConfig.findOne({ key: 'default' }).lean();
    if (current && req.auth?.userId) {
      const lastRev = await SiteConfigRevision.findOne().sort({ version: -1 }).select('version').lean();
      await SiteConfigRevision.create({
        version: (lastRev?.version || 0) + 1,
        snapshot: current as unknown as Record<string, unknown>,
        changedBy: req.auth.userId,
        note: typeof req.body.revisionNote === 'string' ? req.body.revisionNote : 'Admin site-config update',
      });
    }

    const updated = await SiteConfig.findOneAndUpdate(
      { key: 'default' },
      { $set: update },
      { new: true, upsert: true }
    );
    await cacheInvalidatePrefix('cms:');
    await recordAuditLog({ req, action: 'site_config_updated', resource: 'site_config' });
    res.json({ success: true, data: updated });
  })
);

// Mega Menu Management (Section 174)
cmsRouter.put(
  '/admin/mega-menu',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CMS_MANAGE),
  validateBody(
    z.object({
      megaMenu: z.array(
        z.object({
          id: z.string(),
          title: z.object({ bn: z.string(), en: z.string() }),
          url: z.string(),
          order: z.number().int(),
          featuredImageUrl: z.string().optional(),
          columns: z.array(
            z.object({
              heading: z.object({ bn: z.string(), en: z.string() }),
              links: z.array(
                z.object({
                  label: z.object({ bn: z.string(), en: z.string() }),
                  url: z.string(),
                  badge: z.string().optional(),
                })
              ),
            })
          ),
        })
      ),
    })
  ),
  asyncHandler(async (req, res) => {
    const updated = await SiteConfig.findOneAndUpdate(
      { key: 'default' },
      { $set: { 'header.megaMenu': req.body.megaMenu } },
      { new: true, upsert: true }
    );
    await cacheInvalidatePrefix('cms:');
    res.json({ success: true, data: updated.header.megaMenu });
  })
);

// Currency & Measurement Units Configuration (Section 178)
cmsRouter.get(
  '/units-currencies',
  requireDatabase,
  asyncHandler(async (_req, res) => {
    const cfg = await SiteConfig.findOne({ key: 'default' })
      .select('businessRules.currency businessRules.currencies businessRules.measurementUnits')
      .lean();
    res.json({
      success: true,
      data: {
        defaultCurrency: cfg?.businessRules?.currency || env.defaults.currency,
        currencies: cfg?.businessRules?.currencies || [],
        measurementUnits: cfg?.businessRules?.measurementUnits || [],
      },
    });
  })
);

cmsRouter.put(
  '/admin/units-currencies',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CMS_MANAGE),
  validateBody(
    z.object({
      defaultCurrency: z.string().min(2).max(10).optional(),
      currencies: z
        .array(
          z.object({
            code: z.string().min(2).max(10),
            symbol: z.string().min(1).max(6),
            rateFromBdt: z.number().positive(),
            isActive: z.boolean(),
          })
        )
        .optional(),
      measurementUnits: z
        .array(
          z.object({
            code: z.string().min(1).max(20),
            label: z.object({ bn: z.string(), en: z.string() }),
          })
        )
        .optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const setFields: Record<string, unknown> = {};
    if (req.body.defaultCurrency) setFields['businessRules.currency'] = req.body.defaultCurrency;
    if (req.body.currencies) setFields['businessRules.currencies'] = req.body.currencies;
    if (req.body.measurementUnits) setFields['businessRules.measurementUnits'] = req.body.measurementUnits;

    const updated = await SiteConfig.findOneAndUpdate(
      { key: 'default' },
      { $set: setFields },
      { new: true, upsert: true }
    );
    await cacheInvalidatePrefix('cms:');
    res.json({ success: true, data: updated.businessRules });
  })
);

// --- Homepage Visual Builder (Sections 5 & 46) ---
cmsRouter.get(
  '/admin/homepage-sections',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CMS_MANAGE),
  asyncHandler(async (_req, res) => {
    const sections = await HomepageSection.find().sort({ displayOrder: 1 }).lean();
    res.json({ success: true, data: sections });
  })
);

cmsRouter.post(
  '/admin/homepage-sections',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CMS_MANAGE),
  validateBody(
    z.object({
      sectionType: z.string(),
      title: z.object({ bn: z.string(), en: z.string() }),
      description: z.object({ bn: z.string().optional(), en: z.string().optional() }).optional(),
      displayOrder: z.number().int().default(0),
      displayPosition: z.enum(['top', 'middle', 'bottom']).default('middle'),
      isEnabled: z.boolean().default(true),
      visibility: z.enum(['all', 'desktop', 'mobile']).default('all'),
      desktopImageUrl: z.string().optional(),
      mobileImageUrl: z.string().optional(),
      backgroundColor: z.string().optional(),
      productIds: z.array(z.string()).optional(),
      categoryIds: z.array(z.string()).optional(),
      customPayload: z.record(z.string(), z.unknown()).optional(),
      startDate: z.string().optional(),
      endDate: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const section = await HomepageSection.create(req.body);
    await cacheInvalidatePrefix('cms:');
    res.status(201).json({ success: true, data: section });
  })
);

cmsRouter.put(
  '/admin/homepage-sections/reorder',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CMS_MANAGE),
  validateBody(z.object({ orderedIds: z.array(z.string()).min(1) })),
  asyncHandler(async (req, res) => {
    await Promise.all(
      req.body.orderedIds.map((id: string, idx: number) =>
        HomepageSection.updateOne({ _id: id }, { $set: { displayOrder: idx + 1 } })
      )
    );
    await cacheInvalidatePrefix('cms:');
    res.json({ success: true, message: 'Homepage sections reordered' });
  })
);

cmsRouter.patch(
  '/admin/homepage-sections/:id',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CMS_MANAGE),
  asyncHandler(async (req, res) => {
    const updated = await HomepageSection.findByIdAndUpdate(
      req.params.id,
      { $set: req.body },
      { new: true }
    );
    if (!updated) throw new AppError(404, 'NOT_FOUND', 'SECTION_NOT_FOUND');
    await cacheInvalidatePrefix('cms:');
    res.json({ success: true, data: updated });
  })
);

cmsRouter.delete(
  '/admin/homepage-sections/:id',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CMS_MANAGE),
  asyncHandler(async (req, res) => {
    await HomepageSection.deleteOne({ _id: req.params.id });
    await cacheInvalidatePrefix('cms:');
    res.json({ success: true, message: 'Section deleted' });
  })
);

// --- CMS Pages & Blog (Section 47) ---
cmsRouter.get(
  '/pages',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const now = new Date();
    const filter: Record<string, unknown> = {
      isPublished: true,
      $and: [
        { $or: [{ publishAt: { $exists: false } }, { publishAt: null }, { publishAt: { $lte: now } }] },
        { $or: [{ unpublishAt: { $exists: false } }, { unpublishAt: null }, { unpublishAt: { $gte: now } }] },
      ],
    };
    if (req.query.pageType) filter.pageType = String(req.query.pageType);
    const pages = await CmsPage.find(filter).sort({ createdAt: -1 }).lean();
    res.json({ success: true, data: pages });
  })
);

cmsRouter.get(
  '/pages/:slug',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const now = new Date();
    const page = await CmsPage.findOne({
      slug: req.params.slug.toLowerCase(),
      isPublished: true,
      $and: [
        { $or: [{ publishAt: { $exists: false } }, { publishAt: null }, { publishAt: { $lte: now } }] },
        { $or: [{ unpublishAt: { $exists: false } }, { unpublishAt: null }, { unpublishAt: { $gte: now } }] },
      ],
    }).lean();
    if (!page) throw new AppError(404, 'NOT_FOUND', 'PAGE_NOT_FOUND');
    res.json({ success: true, data: page });
  })
);

cmsRouter.post(
  '/admin/pages',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CMS_MANAGE),
  validateBody(
    z.object({
      slug: z.string().optional(),
      pageType: z.enum([
        'about',
        'contact',
        'privacy_policy',
        'terms',
        'return_policy',
        'refund_policy',
        'delivery_policy',
        'faq',
        'blog',
        'custom_landing',
      ]),
      title: z.object({ bn: z.string(), en: z.string() }),
      content: z.object({ bn: z.string(), en: z.string() }),
      featuredImageUrl: z.string().optional(),
      isPublished: z.boolean().optional(),
      publishAt: z.string().optional(),
      unpublishAt: z.string().optional(),
      seo: z.record(z.string(), z.unknown()).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const slug = req.body.slug ? toSlug(req.body.slug) : toSlug(req.body.title.en);
    const page = await CmsPage.create({
      ...req.body,
      slug,
      publishAt: req.body.publishAt ? new Date(req.body.publishAt) : undefined,
      unpublishAt: req.body.unpublishAt ? new Date(req.body.unpublishAt) : undefined,
    });
    res.status(201).json({ success: true, data: page });
  })
);

// --- Feature Flags (Section 86) ---
cmsRouter.get(
  '/feature-flags',
  requireDatabase,
  optionalAuth,
  asyncHandler(async (_req, res) => {
    const flags = await FeatureFlag.find().lean();
    res.json({ success: true, data: flags });
  })
);

cmsRouter.put(
  '/admin/feature-flags/:key',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.FEATURE_FLAGS_MANAGE),
  validateBody(
    z.object({
      name: z.string().optional(),
      description: z.string().optional(),
      isEnabled: z.boolean(),
      rolloutSegments: z.array(z.string()).optional(),
      isExperimental: z.boolean().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const flag = await FeatureFlag.findOneAndUpdate(
      { key: req.params.key },
      { $set: { ...req.body, updatedBy: req.auth!.userId } },
      { new: true, upsert: true }
    );
    await cacheInvalidatePrefix('cms:');
    res.json({ success: true, data: flag });
  })
);

// --- Unified Storage Upload & Delete (Cloudinary & Cloudflare R2) ---
cmsRouter.post(
  '/admin/media/upload',
  requireAuth,
  requirePermission(PERMISSIONS.CMS_MANAGE),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new AppError(400, 'VALIDATION_ERROR', 'FILE_REQUIRED');

    const siteConfig = await SiteConfig.findOne({ key: 'default' }).select('businessRules.activeStorageProvider').lean().catch(() => null);
    const provider =
      req.body.provider === 'r2' || req.body.provider === 'cloudinary'
        ? req.body.provider
        : siteConfig?.businessRules?.activeStorageProvider;

    const uploaded = await uploadMediaBuffer({
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      mimeType: req.file.mimetype,
      folder: typeof req.body.folder === 'string' ? req.body.folder : 'catalog',
      preferredProvider: provider,
    });

    res.status(201).json({ success: true, data: uploaded });
  })
);

cmsRouter.delete(
  '/admin/media',
  requireAuth,
  requirePermission(PERMISSIONS.CMS_MANAGE),
  validateBody(z.object({ provider: z.enum(['cloudinary', 'r2']), publicId: z.string().min(1) })),
  asyncHandler(async (req, res) => {
    await deleteMediaAsset(req.body.provider, req.body.publicId);
    res.json({ success: true, message: 'Media deleted' });
  })
);

// --- Product & CMS Sitemap Feed Helper ---
cmsRouter.get(
  '/admin/catalog-stats',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CMS_MANAGE),
  asyncHandler(async (_req, res) => {
    const [products, categories, pages] = await Promise.all([
      Product.countDocuments({ isActive: true }),
      Category.countDocuments({ isActive: true }),
      CmsPage.countDocuments({ isPublished: true }),
    ]);
    res.json({ success: true, data: { products, categories, pages } });
  })
);
