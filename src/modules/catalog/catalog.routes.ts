import { Router } from 'express';
import { z } from 'zod';
import { PERMISSIONS } from '../../config/roles';
import { cacheGet, cacheInvalidatePrefix, cacheSet } from '../../infrastructure/redis/client';
import { optionalAuth, requireAuth, requirePermission } from '../../middleware/auth';
import { AppError, asyncHandler } from '../../middleware/errorHandler';
import { requireDatabase, validateBody } from '../../middleware/validate';
import { Brand } from '../../models/Brand';
import { ProductAlert, RecentlyViewed } from '../../models/CartWishlistAlert';
import { Category } from '../../models/Category';
import { ProductCollection, WarrantyRecord } from '../../models/Operations';
import { Order } from '../../models/Order';
import { PRODUCT_LABELS, Product } from '../../models/Product';
import { generateRandomToken } from '../../utils/security';
import { generateAutoSku, generateEan13Barcode } from '../../utils/skuAndEta';
import { buildPagination, toSlug } from '../../utils/slug';
import { parseSocialVideoUrl, type ParsedProductVideo } from '../../utils/videoParser';
import { dispatchEventNotification, recordAuditLog } from '../shared/auditAndNotify';

export const catalogRouter = Router();

// --- Categories (Nested + Enable/Disable) ---
catalogRouter.get(
  '/categories',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const includeInactive = req.query.includeInactive === 'true';
    const cacheKey = `catalog:categories:${includeInactive ? 'all' : 'active'}`;
    const cached = await cacheGet(cacheKey);
    if (cached) return res.json({ success: true, data: cached });

    const filter = includeInactive ? {} : { isActive: true };
    const categories = await Category.find(filter).sort({ level: 1, displayOrder: 1 }).lean();
    await cacheSet(cacheKey, categories, 300);
    res.json({ success: true, data: categories });
  })
);

catalogRouter.post(
  '/categories',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CATALOG_MANAGE),
  validateBody(
    z.object({
      name: z.object({ bn: z.string().min(1), en: z.string().min(1) }),
      slug: z.string().optional(),
      description: z.object({ bn: z.string().optional(), en: z.string().optional() }).optional(),
      parentId: z.string().nullable().optional(),
      imageUrl: z.string().optional(),
      iconUrl: z.string().optional(),
      isActive: z.boolean().optional(),
      displayOrder: z.number().optional(),
      isFeatured: z.boolean().optional(),
      seo: z.record(z.string(), z.unknown()).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const slug = req.body.slug ? toSlug(req.body.slug) : toSlug(req.body.name.en);
    let ancestors: unknown[] = [];
    let level = 0;

    if (req.body.parentId) {
      const parent = await Category.findById(req.body.parentId).lean();
      if (!parent) throw new AppError(404, 'NOT_FOUND', 'PARENT_CATEGORY_NOT_FOUND');
      ancestors = [...(parent.ancestors || []), parent._id];
      level = (parent.level || 0) + 1;
    }

    const cat = await Category.create({ ...req.body, slug, ancestors, level });
    await cacheInvalidatePrefix('catalog:');
    await recordAuditLog({ req, action: 'category_created', resource: 'category', resourceId: String(cat._id) });
    res.status(201).json({ success: true, data: cat });
  })
);

catalogRouter.patch(
  '/categories/:id',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CATALOG_MANAGE),
  asyncHandler(async (req, res) => {
    const updated = await Category.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true });
    if (!updated) throw new AppError(404, 'NOT_FOUND', 'CATEGORY_NOT_FOUND');
    await cacheInvalidatePrefix('catalog:');
    res.json({ success: true, data: updated });
  })
);

// Category Attribute Templates (Section 101)
catalogRouter.get(
  '/categories/:id/attributes',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const cat = await Category.findById(req.params.id).select('name slug attributeTemplates').lean();
    if (!cat) throw new AppError(404, 'NOT_FOUND', 'CATEGORY_NOT_FOUND');
    res.json({ success: true, data: cat.attributeTemplates || [] });
  })
);

catalogRouter.put(
  '/categories/:id/attributes',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CATALOG_MANAGE),
  validateBody(
    z.object({
      attributeTemplates: z.array(
        z.object({
          name: z.string().min(1).max(80),
          label: z.object({ bn: z.string().min(1), en: z.string().min(1) }),
          inputType: z.enum(['text', 'select', 'number', 'boolean']).default('text'),
          unit: z.string().max(30).optional(),
          options: z.array(z.string()).default([]),
          isRequired: z.boolean().default(false),
          isFilterable: z.boolean().default(true),
        })
      ),
    })
  ),
  asyncHandler(async (req, res) => {
    const updated = await Category.findByIdAndUpdate(
      req.params.id,
      { $set: { attributeTemplates: req.body.attributeTemplates } },
      { new: true }
    );
    if (!updated) throw new AppError(404, 'NOT_FOUND', 'CATEGORY_NOT_FOUND');
    await cacheInvalidatePrefix('catalog:');
    await recordAuditLog({
      req,
      action: 'category_attributes_updated',
      resource: 'category',
      resourceId: String(updated._id),
    });
    res.json({ success: true, data: updated.attributeTemplates });
  })
);

// --- Brands ---
catalogRouter.get(
  '/brands',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const filter = req.query.includeInactive === 'true' ? {} : { isActive: true };
    const brands = await Brand.find(filter).sort({ displayOrder: 1 }).lean();
    res.json({ success: true, data: brands });
  })
);

catalogRouter.post(
  '/brands',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CATALOG_MANAGE),
  validateBody(
    z.object({
      name: z.object({ bn: z.string().min(1), en: z.string().min(1) }),
      slug: z.string().optional(),
      description: z.object({ bn: z.string().optional(), en: z.string().optional() }).optional(),
      logoUrl: z.string().optional(),
      bannerUrl: z.string().optional(),
      isActive: z.boolean().optional(),
      isFeatured: z.boolean().optional(),
      displayOrder: z.number().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const slug = req.body.slug ? toSlug(req.body.slug) : toSlug(req.body.name.en);
    const brand = await Brand.create({ ...req.body, slug });
    await cacheInvalidatePrefix('catalog:');
    res.status(201).json({ success: true, data: brand });
  })
);

catalogRouter.patch(
  '/brands/:id',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CATALOG_MANAGE),
  asyncHandler(async (req, res) => {
    const updated = await Brand.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true });
    if (!updated) throw new AppError(404, 'NOT_FOUND', 'BRAND_NOT_FOUND');
    await cacheInvalidatePrefix('catalog:');
    res.json({ success: true, data: updated });
  })
);

// --- Products ---
catalogRouter.get(
  '/products',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = buildPagination(req.query.page, req.query.limit);
    const now = new Date();
    const filter: Record<string, unknown> = {
      isActive: true,
      visibility: 'public',
      $and: [
        { $or: [{ publishAt: { $exists: false } }, { publishAt: null }, { publishAt: { $lte: now } }] },
        { $or: [{ unpublishAt: { $exists: false } }, { unpublishAt: null }, { unpublishAt: { $gte: now } }] },
      ],
    };
    if (req.query.categoryId) filter.categoryId = String(req.query.categoryId);
    if (req.query.brandId) filter.brandId = String(req.query.brandId);
    if (req.query.label) filter.labels = String(req.query.label);
    if (req.query.productType) filter.productType = String(req.query.productType);

    const [products, total] = await Promise.all([
      Product.find(filter)
        .populate('categoryId', 'name slug')
        .populate('brandId', 'name slug')
        .sort({ merchandisingPriority: -1, createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Product.countDocuments(filter),
    ]);

    res.json({ success: true, data: products, pagination: { page, limit, total } });
  })
);

// Product Kits List (Section 105)
catalogRouter.get(
  '/kits',
  requireDatabase,
  asyncHandler(async (_req, res) => {
    const kits = await Product.find({ productType: 'kit', isActive: true, visibility: 'public' })
      .populate('kitItems.productId', 'name slug sku regularPrice discountPrice images stock')
      .sort({ createdAt: -1 })
      .lean();
    res.json({ success: true, data: kits });
  })
);

// Barcode Scan Lookup (Section 103)
catalogRouter.get(
  '/products/barcode/:barcode',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const code = req.params.barcode.trim();
    const product = await Product.findOne({
      $or: [{ barcode: code }, { sku: code }, { 'variations.barcode': code }, { 'variations.sku': code }],
    })
      .populate('categoryId', 'name slug')
      .populate('brandId', 'name slug')
      .lean();
    if (!product) throw new AppError(404, 'NOT_FOUND', 'PRODUCT_NOT_FOUND');

    const matchedVariation = product.variations?.find(
      (v) => v.barcode === code || v.sku === code
    );
    res.json({ success: true, data: { product, matchedVariation: matchedVariation || null } });
  })
);

// Product Comparison (Section 12)
catalogRouter.post(
  '/products/compare',
  requireDatabase,
  validateBody(z.object({ productIds: z.array(z.string()).min(2).max(5) })),
  asyncHandler(async (req, res) => {
    const products = await Product.find({
      _id: { $in: req.body.productIds },
      isActive: true,
    })
      .populate('brandId', 'name slug')
      .populate('categoryId', 'name slug')
      .lean();

    const comparison = products.map((p) => ({
      id: p._id,
      name: p.name,
      slug: p.slug,
      sku: p.sku,
      brand: p.brandId,
      category: p.categoryId,
      regularPrice: p.regularPrice,
      discountPrice: p.discountPrice,
      availability: p.stock > 0 ? 'in_stock' : 'out_of_stock',
      stock: p.stock,
      ratingAverage: p.ratingAverage,
      ratingCount: p.ratingCount,
      specifications: p.specifications,
      attributes: p.attributes,
      weightKg: p.weightKg,
      dimensions: p.dimensions,
      imageUrl: p.images?.[0]?.url,
    }));

    res.json({ success: true, data: comparison });
  })
);

// Recently Viewed Products (Section 52)
catalogRouter.get(
  '/products/recently-viewed',
  requireDatabase,
  optionalAuth,
  asyncHandler(async (req, res) => {
    const filter = req.auth
      ? { userId: req.auth.userId }
      : req.cartSessionId
      ? { sessionId: req.cartSessionId }
      : null;

    if (!filter) return res.json({ success: true, data: [] });

    const rv = await RecentlyViewed.findOne(filter)
      .populate({
        path: 'productIds',
        match: { isActive: true, visibility: 'public' },
        select: 'name slug regularPrice discountPrice images labels ratingAverage stock',
      })
      .lean();

    res.json({ success: true, data: rv?.productIds || [] });
  })
);

// Personalized Recommendations (Section 53)
catalogRouter.get(
  '/products/recommendations',
  requireDatabase,
  optionalAuth,
  asyncHandler(async (req, res) => {
    let categoryIds: unknown[] = [];
    if (req.auth) {
      const orders = await Order.find({ userId: req.auth.userId })
        .sort({ createdAt: -1 })
        .limit(5)
        .select('items.productId')
        .lean();
      const orderedIds = orders.flatMap((o) => o.items.map((i) => i.productId));
      if (orderedIds.length) {
        const boughtProducts = await Product.find({ _id: { $in: orderedIds } })
          .select('categoryId')
          .lean();
        categoryIds = boughtProducts.map((p) => p.categoryId);
      }
    }

    const filter: Record<string, unknown> = { isActive: true, visibility: 'public' };
    if (categoryIds.length) filter.categoryId = { $in: categoryIds };

    const products = await Product.find(filter)
      .sort({ soldCount: -1, ratingAverage: -1 })
      .limit(12)
      .lean();

    res.json({ success: true, data: products });
  })
);

// Single Product Details + Track Recently Viewed (Section 10)
catalogRouter.get(
  '/products/:slugOrId',
  requireDatabase,
  optionalAuth,
  asyncHandler(async (req, res) => {
    const key = req.params.slugOrId;
    const isObjectId = /^[0-9a-fA-F]{24}$/.test(key);
    const product = await Product.findOne(isObjectId ? { _id: key } : { slug: key.toLowerCase() })
      .populate('categoryId', 'name slug')
      .populate('brandId', 'name slug')
      .populate('relatedProductIds', 'name slug regularPrice discountPrice images labels ratingAverage stock')
      .populate('frequentlyBoughtTogetherIds', 'name slug regularPrice discountPrice images stock')
      .lean();

    if (!product || (!product.isActive && !req.auth)) {
      throw new AppError(404, 'NOT_FOUND', 'PRODUCT_NOT_FOUND');
    }

    // Increment view count & track recently viewed asynchronously
    Product.updateOne({ _id: product._id }, { $inc: { viewCount: 1 } }).catch(() => {});
    if (req.auth || req.cartSessionId) {
      const rvFilter = req.auth ? { userId: req.auth.userId } : { sessionId: req.cartSessionId };
      RecentlyViewed.findOneAndUpdate(
        rvFilter,
        {
          $pull: { productIds: product._id },
        },
        { upsert: true }
      )
        .then(() =>
          RecentlyViewed.updateOne(rvFilter, {
            $push: { productIds: { $each: [product._id], $position: 0, $slice: 20 } },
          })
        )
        .catch(() => {});
    }

    res.json({ success: true, data: product });
  })
);

const productVideoInputSchema = z.object({
  url: z.string().url(),
  title: z.string().optional(),
});

const productCreateSchema = z.object({
  name: z.object({ bn: z.string().min(1), en: z.string().min(1) }),
  slug: z.string().optional(),
  sku: z.string().min(2).optional(),
  barcode: z.string().optional(),
  productType: z.enum(['simple', 'variable', 'digital', 'combo', 'kit']).default('simple'),
  kitItems: z
    .array(
      z.object({
        productId: z.string(),
        variationId: z.string().optional(),
        quantity: z.number().int().min(1).default(1),
        isOptional: z.boolean().optional(),
      })
    )
    .optional(),
  customizationFields: z
    .array(
      z.object({
        key: z.string().min(1),
        label: z.object({ bn: z.string(), en: z.string() }),
        fieldType: z.enum(['text', 'textarea', 'color', 'measurement', 'select']).default('text'),
        options: z.array(z.string()).optional(),
        required: z.boolean().default(false),
        maxLength: z.number().int().optional(),
        extraPrice: z.number().min(0).optional(),
      })
    )
    .optional(),
  warranty: z
    .object({
      enabled: z.boolean().default(false),
      durationMonths: z.number().int().min(0).default(0),
      type: z.enum(['brand', 'seller', 'manufacturer', 'none']).default('none'),
      terms: z.object({ bn: z.string().optional(), en: z.string().optional() }).optional(),
    })
    .optional(),
  documents: z
    .array(
      z.object({
        title: z.object({ bn: z.string(), en: z.string() }),
        docType: z.enum(['manual', 'spec_sheet', 'warranty', 'certificate', 'other']).default('manual'),
        url: z.string().url(),
        publicId: z.string().optional(),
        provider: z.enum(['cloudinary', 'r2']).optional(),
      })
    )
    .optional(),
  availabilityConfig: z
    .object({
      status: z.enum(['in_stock', 'preorder', 'temporarily_stopped']).default('in_stock'),
      allowPreorder: z.boolean().default(false),
      preorderReleaseDate: z.string().optional(),
      preorderDepositPercent: z.number().min(0).max(100).optional(),
      allowedDivisions: z.array(z.string()).default([]),
      blockedDivisions: z.array(z.string()).default([]),
      temporaryStopReason: z.object({ bn: z.string().optional(), en: z.string().optional() }).optional(),
    })
    .optional(),
  replacementProductIds: z.array(z.string()).optional(),
  publishAt: z.string().optional(),
  unpublishAt: z.string().optional(),
  categoryId: z.string(),
  subcategoryIds: z.array(z.string()).optional(),
  brandId: z.string().optional(),
  shortDescription: z.object({ bn: z.string().optional(), en: z.string().optional() }).optional(),
  description: z.object({ bn: z.string().optional(), en: z.string().optional() }).optional(),
  specifications: z
    .array(
      z.object({
        key: z.object({ bn: z.string(), en: z.string() }),
        value: z.object({ bn: z.string(), en: z.string() }),
      })
    )
    .optional(),
  regularPrice: z.number().min(0),
  discountPrice: z.number().min(0).optional(),
  costPrice: z.number().min(0).optional(),
  taxPercent: z.number().min(0).max(100).optional(),
  stock: z.number().int().min(0).default(0),
  lowStockThreshold: z.number().int().min(0).optional(),
  weightKg: z.number().min(0).optional(),
  dimensions: z
    .object({ lengthCm: z.number().optional(), widthCm: z.number().optional(), heightCm: z.number().optional() })
    .optional(),
  images: z
    .array(
      z.object({
        url: z.string().url(),
        publicId: z.string().optional(),
        provider: z.enum(['cloudinary', 'r2']).optional(),
        altText: z.object({ bn: z.string().optional(), en: z.string().optional() }).optional(),
        isPrimary: z.boolean().optional(),
      })
    )
    .optional(),
  videoUrls: z.array(productVideoInputSchema).optional(),
  attributes: z.array(z.object({ name: z.string(), values: z.array(z.string()) })).optional(),
  variations: z
    .array(
      z.object({
        sku: z.string(),
        barcode: z.string().optional(),
        attributes: z.record(z.string(), z.string()),
        regularPrice: z.number().min(0),
        discountPrice: z.number().min(0).optional(),
        costPrice: z.number().min(0).optional(),
        stock: z.number().int().min(0),
        imageUrl: z.string().optional(),
        weightKg: z.number().optional(),
        isActive: z.boolean().optional(),
      })
    )
    .optional(),
  labels: z.array(z.enum(PRODUCT_LABELS)).optional(),
  visibility: z.enum(['public', 'hidden', 'draft']).optional(),
  isActive: z.boolean().optional(),
  displayPosition: z.number().optional(),
  merchandisingPriority: z.number().optional(),
  freeDelivery: z.boolean().optional(),
  relatedProductIds: z.array(z.string()).optional(),
  frequentlyBoughtTogetherIds: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  seo: z.record(z.string(), z.unknown()).optional(),
  vendorId: z.string().optional(),
  branchId: z.string().optional(),
});

function parseProductVideos(inputs?: Array<{ url: string; title?: string }>): ParsedProductVideo[] {
  if (!inputs?.length) return [];
  const parsed: ParsedProductVideo[] = [];
  for (const item of inputs) {
    const v = parseSocialVideoUrl(item.url, item.title);
    if (!v) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'UNSUPPORTED_PRODUCT_VIDEO_URL',
        { url: item.url, supported: ['youtube', 'facebook', 'tiktok', 'instagram', 'vimeo', 'direct'] }
      );
    }
    parsed.push(v);
  }
  return parsed;
}

catalogRouter.post(
  '/products',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CATALOG_MANAGE),
  validateBody(productCreateSchema),
  asyncHandler(async (req, res) => {
    const { videoUrls, regularPrice, discountPrice, sku, barcode, variations, availabilityConfig, publishAt, unpublishAt, ...rest } =
      req.body;
    const videos = parseProductVideos(videoUrls);
    const slug = req.body.slug ? toSlug(req.body.slug) : toSlug(req.body.name.en);
    const resolvedSku = sku?.trim() || generateAutoSku({ title: req.body.name.en });
    const resolvedBarcode = barcode?.trim() || generateEan13Barcode();
    const resolvedVariations = Array.isArray(variations)
      ? variations.map((v: Record<string, unknown>, idx: number) => ({
          ...v,
          sku: typeof v.sku === 'string' && v.sku.trim() ? v.sku : `${resolvedSku}-V${idx + 1}`,
          barcode: typeof v.barcode === 'string' && v.barcode.trim() ? v.barcode : generateEan13Barcode(),
        }))
      : undefined;

    const discountPercent =
      discountPrice !== undefined && discountPrice < regularPrice && regularPrice > 0
        ? Math.round(((regularPrice - discountPrice) / regularPrice) * 100)
        : 0;

    const product = await Product.create({
      ...rest,
      sku: resolvedSku,
      barcode: resolvedBarcode,
      variations: resolvedVariations,
      slug,
      regularPrice,
      discountPrice,
      discountPercent,
      videos,
      ...(availabilityConfig
        ? {
            availabilityConfig: {
              ...availabilityConfig,
              preorderReleaseDate: availabilityConfig.preorderReleaseDate
                ? new Date(availabilityConfig.preorderReleaseDate)
                : undefined,
            },
          }
        : {}),
      ...(publishAt ? { publishAt: new Date(publishAt) } : {}),
      ...(unpublishAt ? { unpublishAt: new Date(unpublishAt) } : {}),
    });

    await cacheInvalidatePrefix('catalog:');
    await recordAuditLog({
      req,
      action: 'product_created',
      resource: 'product',
      resourceId: String(product._id),
      after: { sku: product.sku, barcode: product.barcode, name: product.name },
    });

    res.status(201).json({ success: true, data: product });
  })
);

catalogRouter.patch(
  '/products/:id',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CATALOG_MANAGE),
  asyncHandler(async (req, res) => {
    const existing = await Product.findById(req.params.id);
    if (!existing) throw new AppError(404, 'NOT_FOUND', 'PRODUCT_NOT_FOUND');

    const prevStock = existing.stock;
    const prevEffectivePrice = existing.discountPrice ?? existing.regularPrice;

    const payload = { ...req.body } as Record<string, unknown>;
    if (Array.isArray(req.body.videoUrls)) {
      payload.videos = parseProductVideos(req.body.videoUrls);
      delete payload.videoUrls;
    }

    const nextRegular = (payload.regularPrice as number) ?? existing.regularPrice;
    const nextDiscount = (payload.discountPrice as number | undefined) ?? existing.discountPrice;
    if (nextDiscount !== undefined && nextDiscount < nextRegular && nextRegular > 0) {
      payload.discountPercent = Math.round(((nextRegular - nextDiscount) / nextRegular) * 100);
    }

    const updated = await Product.findByIdAndUpdate(existing._id, { $set: payload }, { new: true });
    await cacheInvalidatePrefix('catalog:');

    // Trigger Back-in-Stock Alerts (Section 55)
    if (updated && prevStock <= 0 && updated.stock > 0) {
      const alerts = await ProductAlert.find({
        type: 'back_in_stock',
        productId: updated._id,
        isNotified: false,
      }).limit(200);
      for (const alert of alerts) {
        await dispatchEventNotification({
          eventKey: 'back_in_stock',
          userId: alert.userId ? String(alert.userId) : undefined,
          email: alert.email,
          mobile: alert.mobile,
          vars: { productName: updated.name.bn || updated.name.en },
        });
        alert.isNotified = true;
        alert.notifiedAt = new Date();
        await alert.save();
      }
    }

    // Trigger Price-Drop Alerts (Section 56)
    const nextEffectivePrice = updated ? updated.discountPrice ?? updated.regularPrice : prevEffectivePrice;
    if (updated && nextEffectivePrice < prevEffectivePrice) {
      const priceAlerts = await ProductAlert.find({
        type: 'price_drop',
        productId: updated._id,
        isNotified: false,
      }).limit(200);
      for (const alert of priceAlerts) {
        if (alert.targetPrice && nextEffectivePrice > alert.targetPrice) continue;
        await dispatchEventNotification({
          eventKey: 'price_drop',
          userId: alert.userId ? String(alert.userId) : undefined,
          email: alert.email,
          mobile: alert.mobile,
          vars: { productName: updated.name.bn || updated.name.en },
        });
        alert.isNotified = true;
        alert.notifiedAt = new Date();
        await alert.save();
      }
    }

    await recordAuditLog({
      req,
      action: 'product_updated',
      resource: 'product',
      resourceId: String(existing._id),
    });

    res.json({ success: true, data: updated });
  })
);

catalogRouter.post(
  '/products/bulk-update',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CATALOG_MANAGE),
  validateBody(
    z.object({
      updates: z
        .array(
          z.object({
            productId: z.string(),
            regularPrice: z.number().min(0).optional(),
            discountPrice: z.number().min(0).optional(),
            stock: z.number().int().min(0).optional(),
            isActive: z.boolean().optional(),
            visibility: z.enum(['public', 'hidden', 'draft']).optional(),
            labels: z.array(z.enum(PRODUCT_LABELS)).optional(),
          })
        )
        .min(1)
        .max(100),
    })
  ),
  asyncHandler(async (req, res) => {
    let modifiedCount = 0;
    for (const item of req.body.updates) {
      const { productId, ...fields } = item;
      const updateFields: Record<string, unknown> = { ...fields };
      if (
        fields.regularPrice !== undefined &&
        fields.discountPrice !== undefined &&
        fields.discountPrice < fields.regularPrice &&
        fields.regularPrice > 0
      ) {
        updateFields.discountPercent = Math.round(
          ((fields.regularPrice - fields.discountPrice) / fields.regularPrice) * 100
        );
      }
      const result = await Product.updateOne({ _id: productId }, { $set: updateFields });
      if (result.matchedCount > 0) modifiedCount += 1;
    }

    await cacheInvalidatePrefix('catalog:');
    await recordAuditLog({
      req,
      action: 'products_bulk_updated',
      resource: 'product',
      after: { requested: req.body.updates.length, modifiedCount },
    });

    res.json({ success: true, data: { modifiedCount } });
  })
);

// Product Replacement Alternatives (Section 110)
catalogRouter.get(
  '/products/:id/replacements',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const prod = await Product.findById(req.params.id)
      .populate('replacementProductIds', 'name slug sku regularPrice discountPrice images stock labels')
      .select('name replacementProductIds categoryId')
      .lean();
    if (!prod) throw new AppError(404, 'NOT_FOUND', 'PRODUCT_NOT_FOUND');

    let replacements: unknown[] = prod.replacementProductIds || [];
    if (replacements.length === 0) {
      replacements = await Product.find({
        _id: { $ne: prod._id },
        categoryId: prod.categoryId,
        isActive: true,
        visibility: 'public',
        stock: { $gt: 0 },
      })
        .select('name slug sku regularPrice discountPrice images stock labels')
        .sort({ soldCount: -1 })
        .limit(6)
        .lean();
    }

    res.json({ success: true, data: replacements });
  })
);

// Product Warranty Lookup & Claims (Section 107)
catalogRouter.get(
  '/warranties/my',
  requireDatabase,
  requireAuth,
  asyncHandler(async (req, res) => {
    const records = await WarrantyRecord.find({ userId: req.auth!.userId })
      .populate('productId', 'name slug sku images')
      .sort({ createdAt: -1 })
      .lean();
    res.json({ success: true, data: records });
  })
);

catalogRouter.get(
  '/warranties/lookup/:warrantyNumber',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const record = await WarrantyRecord.findOne({
      warrantyNumber: req.params.warrantyNumber.trim().toUpperCase(),
    })
      .populate('productId', 'name slug sku warranty')
      .lean();
    if (!record) throw new AppError(404, 'NOT_FOUND', 'WARRANTY_NOT_FOUND');
    res.json({ success: true, data: record });
  })
);

catalogRouter.post(
  '/warranties/:warrantyNumber/claim',
  requireDatabase,
  optionalAuth,
  validateBody(z.object({ customerMobile: z.string().min(6), issueDescription: z.string().min(5).max(1000) })),
  asyncHandler(async (req, res) => {
    const record = await WarrantyRecord.findOne({
      warrantyNumber: req.params.warrantyNumber.trim().toUpperCase(),
    });
    if (!record) throw new AppError(404, 'NOT_FOUND', 'WARRANTY_NOT_FOUND');
    if (record.customerMobile !== req.body.customerMobile && req.auth?.role === 'customer') {
      throw new AppError(403, 'FORBIDDEN', 'MOBILE_MISMATCH');
    }
    if (record.expiryDate < new Date()) {
      record.status = 'expired';
      await record.save();
      throw new AppError(400, 'VALIDATION_ERROR', 'WARRANTY_EXPIRED');
    }
    record.status = 'claimed';
    record.claimNotes.push({
      note: req.body.issueDescription,
      status: 'claimed',
      actorId: req.auth?.userId as unknown as never,
      createdAt: new Date(),
    });
    await record.save();
    res.json({ success: true, data: record });
  })
);

catalogRouter.patch(
  '/admin/warranties/:id',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CATALOG_MANAGE),
  validateBody(
    z.object({
      status: z.enum(['active', 'claimed', 'under_service', 'resolved', 'expired']),
      note: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const record = await WarrantyRecord.findById(req.params.id);
    if (!record) throw new AppError(404, 'NOT_FOUND', 'WARRANTY_NOT_FOUND');
    record.status = req.body.status;
    if (req.body.note) {
      record.claimNotes.push({
        note: req.body.note,
        status: req.body.status,
        actorId: req.auth!.userId as unknown as never,
        createdAt: new Date(),
      });
    }
    await record.save();
    res.json({ success: true, data: record });
  })
);

// Dynamic Product Collections Builder (Sections 175-176)
catalogRouter.get(
  '/collections',
  requireDatabase,
  asyncHandler(async (_req, res) => {
    const now = new Date();
    const collections = await ProductCollection.find({
      isPublished: true,
      $and: [
        { $or: [{ publishAt: { $exists: false } }, { publishAt: null }, { publishAt: { $lte: now } }] },
        { $or: [{ unpublishAt: { $exists: false } }, { unpublishAt: null }, { unpublishAt: { $gte: now } }] },
      ],
    })
      .sort({ displayOrder: 1 })
      .lean();
    res.json({ success: true, data: collections });
  })
);

catalogRouter.get(
  '/collections/:slug',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const collection = await ProductCollection.findOne({
      slug: req.params.slug.toLowerCase(),
      isPublished: true,
    })
      .populate('productIds', 'name slug sku regularPrice discountPrice images labels stock ratingAverage')
      .lean();
    if (!collection) throw new AppError(404, 'NOT_FOUND', 'COLLECTION_NOT_FOUND');
    res.json({ success: true, data: collection });
  })
);

catalogRouter.post(
  '/admin/collections',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CATALOG_MANAGE),
  validateBody(
    z.object({
      title: z.object({ bn: z.string().min(1), en: z.string().min(1) }),
      slug: z.string().optional(),
      description: z.object({ bn: z.string().optional(), en: z.string().optional() }).optional(),
      bannerUrl: z.string().optional(),
      productIds: z.array(z.string()).default([]),
      filterQuery: z.record(z.string(), z.unknown()).optional(),
      isPublished: z.boolean().default(true),
      publishAt: z.string().optional(),
      unpublishAt: z.string().optional(),
      displayOrder: z.number().int().default(0),
    })
  ),
  asyncHandler(async (req, res) => {
    const slug = req.body.slug ? toSlug(req.body.slug) : `${toSlug(req.body.title.en)}-${generateRandomToken(2)}`;
    const doc = await ProductCollection.create({
      ...req.body,
      slug,
      publishAt: req.body.publishAt ? new Date(req.body.publishAt) : undefined,
      unpublishAt: req.body.unpublishAt ? new Date(req.body.unpublishAt) : undefined,
    });
    res.status(201).json({ success: true, data: doc });
  })
);

catalogRouter.patch(
  '/admin/collections/:id',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CATALOG_MANAGE),
  asyncHandler(async (req, res) => {
    const updated = await ProductCollection.findByIdAndUpdate(
      req.params.id,
      { $set: req.body },
      { new: true }
    );
    if (!updated) throw new AppError(404, 'NOT_FOUND', 'COLLECTION_NOT_FOUND');
    res.json({ success: true, data: updated });
  })
);
