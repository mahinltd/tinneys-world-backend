import { Router } from 'express';
import { z } from 'zod';
import { PERMISSIONS } from '../../config/roles';
import { Type } from '../../infrastructure/ai/adapters';
import { executeAiTask } from '../../infrastructure/ai/aiOrchestrator';
import { ensureAiCatalogBootstrapped } from '../../infrastructure/ai/providerCatalog';
import { optionalAuth, requireAuth, requirePermission } from '../../middleware/auth';
import { AppError, asyncHandler } from '../../middleware/errorHandler';
import { createRateLimiter } from '../../middleware/rateLimit';
import { validateBody, requireDatabase } from '../../middleware/validate';
import { AiFeatureMapping, AiProviderConfig, AiTaskQueue } from '../../models/AiSystem';
import { Category } from '../../models/Category';
import { SiteConfig } from '../../models/Cms';
import { Order } from '../../models/Order';
import { Product } from '../../models/Product';
import { ProductReview } from '../../models/Review';
import { FaqItem } from '../../models/Support';
import { parseAiSearchFilterPayload } from '../../utils/skuAndEta';

export const aiRouter = Router();

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Public-safe AI readiness status (never exposes keys or internal errors)
aiRouter.get(
  '/status',
  requireDatabase,
  asyncHandler(async (_req, res) => {
    await ensureAiCatalogBootstrapped();
    const [providers, features] = await Promise.all([
      AiProviderConfig.find({ isEnabled: true, emergencyDisabled: false })
        .select('providerKey displayName tier health.status keys.isEnabled keys.healthStatus')
        .lean(),
      AiFeatureMapping.find().select('featureKey isEnabled routingStrategy defaultProvider defaultModel').lean(),
    ]);

    const availableProviders = providers
      .filter((p) => p.keys?.some((k) => k.isEnabled && k.healthStatus !== 'invalid' && k.healthStatus !== 'expired'))
      .map((p) => ({
        providerKey: p.providerKey,
        displayName: p.displayName,
        tier: p.tier,
        healthStatus: p.health?.status || 'disconnected',
      }));

    res.json({
      success: true,
      data: {
        ready: availableProviders.length > 0,
        activeProvidersCount: availableProviders.length,
        availableProviders,
        features,
      },
    });
  })
);

// 193 & 205 & 210. AI Smart Search Assistant (Multi-Provider + Automatic Failover)
aiRouter.post(
  '/search-assistant',
  createRateLimiter('search'),
  requireDatabase,
  validateBody(
    z.object({
      query: z.string().min(2).max(300),
      lang: z.enum(['bn', 'en']).optional(),
      limit: z.number().int().min(1).max(30).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const { query, lang, limit = 12 } = req.body;
    const targetLang = lang || req.lang || 'bn';

    const aiResult = await executeAiTask({
      featureKey: 'product_search',
      taskType: 'search',
      requireJson: true,
      variables: { query, lang: targetLang },
      geminiSchema: {
        type: Type.OBJECT,
        properties: {
          keywords: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Core product search keywords extracted from the query.',
          },
          minPrice: { type: Type.NUMBER, description: 'Minimum price in BDT if mentioned.' },
          maxPrice: { type: Type.NUMBER, description: 'Maximum price in BDT if mentioned.' },
          categoryHint: { type: Type.STRING, description: 'Category name hint if mentioned.' },
          brandHint: { type: Type.STRING, description: 'Brand name hint if mentioned.' },
          sort: {
            type: Type.STRING,
            description: 'One of price_asc, price_desc, newest, best_selling, highest_rated, relevant.',
          },
          inStockOnly: { type: Type.BOOLEAN, description: 'True if user asked for available/in-stock.' },
        },
        required: ['keywords'],
      },
    });

    const intent = parseAiSearchFilterPayload(aiResult.text || '{}');
    const filter: Record<string, unknown> = { isActive: true, visibility: 'public' };

    if (intent.inStockOnly) {
      filter.stock = { $gt: 0 };
    }
    if (intent.minPrice !== undefined || intent.maxPrice !== undefined) {
      const priceRange: Record<string, number> = {};
      if (intent.minPrice !== undefined) priceRange.$gte = intent.minPrice;
      if (intent.maxPrice !== undefined) priceRange.$lte = intent.maxPrice;
      filter.regularPrice = priceRange;
    }

    const searchTerms = [
      ...intent.keywords,
      ...(intent.categoryHint ? [intent.categoryHint] : []),
      ...(intent.brandHint ? [intent.brandHint] : []),
    ].filter(Boolean);

    if (searchTerms.length > 0) {
      const orClauses = searchTerms.map((term) => {
        const rx = new RegExp(escapeRegex(term), 'i');
        return {
          $or: [{ 'name.bn': rx }, { 'name.en': rx }, { tags: rx }, { sku: rx }],
        };
      });
      filter.$or = orClauses;
    }

    const sortMap: Record<string, Record<string, 1 | -1>> = {
      price_asc: { discountPrice: 1, regularPrice: 1 },
      price_desc: { discountPrice: -1, regularPrice: -1 },
      newest: { createdAt: -1 },
      best_selling: { soldCount: -1 },
      highest_rated: { ratingAverage: -1 },
      relevant: { merchandisingPriority: -1, soldCount: -1 },
    };

    let products = await Product.find(filter)
      .populate('categoryId', 'name slug')
      .populate('brandId', 'name slug')
      .sort(sortMap[intent.sort || 'relevant'] || sortMap.relevant)
      .limit(limit)
      .lean();

    let fallbackUsed = false;
    if (products.length === 0) {
      products = await Product.find({ isActive: true, visibility: 'public' })
        .sort({ soldCount: -1, ratingAverage: -1 })
        .limit(limit)
        .lean();
      fallbackUsed = true;
    }

    res.json({
      success: true,
      data: {
        query,
        lang: targetLang,
        intent,
        fallbackUsed,
        products,
        aiMeta: {
          providerKey: aiResult.providerKey,
          modelId: aiResult.modelId,
          tier: aiResult.tier,
          providerFallbackUsed: aiResult.fallbackUsed,
          cacheHit: aiResult.cacheHit,
        },
      },
    });
  })
);

// 194 & 205 & 210. AI Personalized Product Recommendations
aiRouter.post(
  '/recommendations',
  createRateLimiter('api'),
  requireDatabase,
  optionalAuth,
  validateBody(
    z.object({
      preferencePrompt: z.string().max(400).optional(),
      budgetBdt: z.number().positive().optional(),
      limit: z.number().int().min(1).max(10).optional(),
      lang: z.enum(['bn', 'en']).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const { preferencePrompt = '', budgetBdt, limit = 5, lang } = req.body;
    const targetLang = lang || req.lang || 'bn';

    let recentOrderedCategoryIds: unknown[] = [];
    if (req.auth) {
      const orders = await Order.find({ userId: req.auth.userId })
        .sort({ createdAt: -1 })
        .limit(5)
        .select('items.productId')
        .lean();
      const ids = orders.flatMap((o) => o.items.map((i) => i.productId));
      if (ids.length > 0) {
        const orderedProducts = await Product.find({ _id: { $in: ids } }).select('categoryId').lean();
        recentOrderedCategoryIds = orderedProducts.map((p) => p.categoryId);
      }
    }

    const candidateFilter: Record<string, unknown> = {
      isActive: true,
      visibility: 'public',
      stock: { $gt: 0 },
    };
    if (budgetBdt) {
      candidateFilter.regularPrice = { $lte: budgetBdt };
    }

    const candidates = await Product.find(candidateFilter)
      .sort(recentOrderedCategoryIds.length ? { soldCount: -1 } : { merchandisingPriority: -1, soldCount: -1 })
      .select('sku name regularPrice discountPrice ratingAverage labels tags')
      .limit(30)
      .lean();

    if (candidates.length === 0) {
      return res.json({ success: true, data: { recommendations: [] } });
    }

    const catalogSummary = candidates.map((p) => ({
      sku: p.sku,
      nameEn: p.name.en,
      nameBn: p.name.bn,
      price: p.discountPrice ?? p.regularPrice,
      rating: p.ratingAverage,
      tags: p.tags?.slice(0, 4) || [],
    }));

    const aiResult = await executeAiTask({
      featureKey: 'product_recommendation',
      taskType: 'recommendation',
      requireJson: true,
      variables: {
        limit,
        lang: targetLang,
        langLabel: targetLang === 'bn' ? 'Bangla' : 'English',
        preferencePrompt: preferencePrompt || 'Best value popular items',
        budgetBdt: budgetBdt || 'any',
        catalogSummary: JSON.stringify(catalogSummary),
      },
      geminiSchema: {
        type: Type.OBJECT,
        properties: {
          picks: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                sku: { type: Type.STRING },
                reason: { type: Type.STRING },
              },
              required: ['sku', 'reason'],
            },
          },
        },
        required: ['picks'],
      },
    });

    const parsed = (aiResult.parsedJson || {}) as {
      picks?: Array<{ sku: string; reason: string }>;
    };
    const picks = Array.isArray(parsed.picks) ? parsed.picks : [];

    const pickedSkus = picks.map((p) => p.sku);
    const fullProducts = await Product.find({ sku: { $in: pickedSkus }, isActive: true }).lean();
    const bySku = new Map(fullProducts.map((p) => [p.sku, p]));

    const recommendations = picks
      .map((pick) => {
        const product = bySku.get(pick.sku);
        return product ? { product, reason: pick.reason } : null;
      })
      .filter(Boolean);

    res.json({
      success: true,
      data: {
        lang: targetLang,
        recommendations,
        aiMeta: {
          providerKey: aiResult.providerKey,
          modelId: aiResult.modelId,
          tier: aiResult.tier,
          providerFallbackUsed: aiResult.fallbackUsed,
          cacheHit: aiResult.cacheHit,
        },
      },
    });
  })
);

// 195 & 210 & 213. AI Customer Support Assistant (PII-scrubbed before external provider)
aiRouter.post(
  '/support-assistant',
  createRateLimiter('contact'),
  requireDatabase,
  optionalAuth,
  validateBody(
    z.object({
      question: z.string().min(2).max(1000),
      orderNumber: z.string().max(60).optional(),
      customerMobile: z.string().max(25).optional(),
      lang: z.enum(['bn', 'en']).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const { question, orderNumber, customerMobile, lang } = req.body;
    const targetLang = lang || req.lang || 'bn';

    const [faqs, siteConfig] = await Promise.all([
      FaqItem.find({ isActive: true }).sort({ displayOrder: 1 }).limit(15).lean(),
      SiteConfig.findOne({ key: 'default' })
        .select('footer.contactPhone footer.contactEmail businessRules.insideDhakaCharge businessRules.outsideDhakaCharge businessRules.freeDeliveryMinOrderAmount')
        .lean(),
    ]);

    let verifiedOrderContext: Record<string, unknown> | null = null;
    if (orderNumber) {
      const orderFilter: Record<string, unknown> = { orderNumber: orderNumber.trim().toUpperCase() };
      if (req.auth && !customerMobile) {
        orderFilter.userId = req.auth.userId;
      } else if (customerMobile) {
        orderFilter['customer.mobile'] = customerMobile.trim();
      } else {
        orderFilter._id = null;
      }

      const order = await Order.findOne(orderFilter)
        .select('orderNumber status estimatedDelivery pricing.totalAmount payment.method payment.status courier.provider courier.trackingNumber')
        .lean();

      if (order) {
        verifiedOrderContext = {
          orderNumber: order.orderNumber,
          status: order.status,
          totalAmount: order.pricing.totalAmount,
          paymentMethod: order.payment.method,
          paymentStatus: order.payment.status,
          courierProvider: order.courier?.provider,
          trackingNumber: order.courier?.trackingNumber,
          estimatedDelivery: order.estimatedDelivery,
        };
      }
    }

    const contextBlock = {
      storePolicies: {
        insideDhakaChargeBdt: siteConfig?.businessRules?.insideDhakaCharge ?? 60,
        outsideDhakaChargeBdt: siteConfig?.businessRules?.outsideDhakaCharge ?? 120,
        freeDeliveryMinOrderBdt: siteConfig?.businessRules?.freeDeliveryMinOrderAmount ?? 0,
        supportPhone: siteConfig?.footer?.contactPhone || '',
        supportEmail: siteConfig?.footer?.contactEmail || '',
      },
      faqs: faqs.map((f) => ({
        q: targetLang === 'bn' ? f.question.bn : f.question.en,
        a: targetLang === 'bn' ? f.answer.bn : f.answer.en,
      })),
      verifiedOrder: verifiedOrderContext,
    };

    const aiResult = await executeAiTask({
      featureKey: 'customer_support',
      taskType: 'support',
      requireJson: false,
      variables: {
        langLabel: targetLang === 'bn' ? 'Bangla' : 'English',
        contextJson: JSON.stringify(contextBlock),
        question,
      },
    });

    res.json({
      success: true,
      data: {
        lang: targetLang,
        answer: aiResult.text.trim(),
        orderMatched: Boolean(verifiedOrderContext),
        aiMeta: {
          providerKey: aiResult.providerKey,
          modelId: aiResult.modelId,
          tier: aiResult.tier,
          providerFallbackUsed: aiResult.fallbackUsed,
          cacheHit: aiResult.cacheHit,
          redactedPiiCount: aiResult.redactedCount,
        },
      },
    });
  })
);

// 210. AI Category Search Assistant
aiRouter.post(
  '/category-assistant',
  createRateLimiter('search'),
  requireDatabase,
  validateBody(
    z.object({
      query: z.string().min(2).max(200),
      lang: z.enum(['bn', 'en']).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const { query, lang } = req.body;
    const targetLang = lang || req.lang || 'bn';

    const categories = await Category.find({ isActive: true })
      .select('slug name description')
      .limit(60)
      .lean();

    if (categories.length === 0) {
      return res.json({ success: true, data: { matchedCategories: [] } });
    }

    const catList = categories.map((c) => ({
      slug: c.slug,
      nameBn: c.name.bn,
      nameEn: c.name.en,
    }));

    const aiResult = await executeAiTask({
      featureKey: 'category_search_assistant',
      taskType: 'category_assistant',
      requireJson: true,
      variables: {
        query,
        categoriesJson: JSON.stringify(catList),
      },
    });

    const parsed = (aiResult.parsedJson || {}) as {
      matchedSlugs?: string[];
      reasonBn?: string;
      reasonEn?: string;
    };
    const slugs = Array.isArray(parsed.matchedSlugs) ? parsed.matchedSlugs : [];
    const matchedCategories = categories.filter((c) => slugs.includes(c.slug));

    res.json({
      success: true,
      data: {
        lang: targetLang,
        matchedCategories,
        reason: targetLang === 'bn' ? parsed.reasonBn : parsed.reasonEn,
        aiMeta: {
          providerKey: aiResult.providerKey,
          modelId: aiResult.modelId,
          tier: aiResult.tier,
          cacheHit: aiResult.cacheHit,
        },
      },
    });
  })
);

// 210. AI Product Description Generator (Staff)
aiRouter.post(
  '/description-generator',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CATALOG_MANAGE),
  validateBody(
    z.object({
      productId: z.string().optional(),
      productName: z.string().min(2).max(200).optional(),
      categoryName: z.string().max(120).optional(),
      brandName: z.string().max(120).optional(),
      specs: z.record(z.string(), z.unknown()).optional(),
      tone: z.enum(['professional', 'persuasive', 'concise', 'friendly']).optional(),
      queueBackground: z.boolean().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    let productName = req.body.productName || '';
    let categoryName = req.body.categoryName || 'General';
    let brandName = req.body.brandName || 'Tinney’s World';
    let specs = req.body.specs || {};

    if (req.body.productId) {
      const prod = await Product.findById(req.body.productId)
        .populate('categoryId', 'name')
        .populate('brandId', 'name')
        .lean();
      if (!prod) throw new AppError(404, 'Product not found', 'PRODUCT_NOT_FOUND');
      productName = productName || prod.name.en || prod.name.bn;
      const cat = prod.categoryId as unknown as { name?: { en?: string; bn?: string } } | null;
      const brand = prod.brandId as unknown as { name?: { en?: string; bn?: string } } | null;
      categoryName = cat?.name?.en || cat?.name?.bn || categoryName;
      brandName = brand?.name?.en || brand?.name?.bn || brandName;
      specs = Object.keys(specs).length > 0 ? specs : { specifications: prod.specifications, attributes: prod.attributes };
    }

    if (!productName) {
      throw new AppError(400, 'productName or productId is required', 'VALIDATION_ERROR');
    }

    const variables = {
      productName,
      categoryName,
      brandName,
      specsJson: JSON.stringify(specs),
      tone: req.body.tone || 'persuasive',
    };

    if (req.body.queueBackground) {
      const job = await AiTaskQueue.create({
        jobType: 'description_generator',
        featureKey: 'description_generator',
        status: 'queued',
        payload: variables,
        createdBy: req.auth!.userId,
      });
      return res.status(202).json({ success: true, data: { queued: true, jobId: job._id } });
    }

    const aiResult = await executeAiTask({
      featureKey: 'description_generator',
      taskType: 'description',
      requireJson: true,
      variables,
    });

    res.json({
      success: true,
      data: {
        generated: aiResult.parsedJson || { raw: aiResult.text },
        aiMeta: {
          providerKey: aiResult.providerKey,
          modelId: aiResult.modelId,
          tier: aiResult.tier,
          usage: aiResult.usage,
        },
      },
    });
  })
);

// 210. AI Review Sentiment Analysis (Staff)
aiRouter.post(
  '/review-sentiment',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.REVIEWS_MODERATE),
  validateBody(
    z.object({
      productId: z.string().min(1),
      limit: z.number().int().min(1).max(50).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const product = await Product.findById(req.body.productId).select('name sku').lean();
    if (!product) throw new AppError(404, 'Product not found', 'PRODUCT_NOT_FOUND');

    const reviews = await ProductReview.find({ productId: product._id })
      .sort({ createdAt: -1 })
      .limit(req.body.limit || 25)
      .select('rating title comment verifiedPurchase createdAt')
      .lean();

    if (reviews.length === 0) {
      return res.json({
        success: true,
        data: { productId: product._id, reviewCount: 0, analysis: null },
      });
    }

    const aiResult = await executeAiTask({
      featureKey: 'review_sentiment',
      taskType: 'sentiment',
      requireJson: true,
      variables: {
        productName: product.name.en || product.name.bn,
        reviewCount: reviews.length,
        reviewsJson: JSON.stringify(
          reviews.map((r) => ({
            rating: r.rating,
            title: r.title,
            comment: r.comment,
            verified: r.verifiedPurchase,
          }))
        ),
      },
    });

    res.json({
      success: true,
      data: {
        productId: product._id,
        reviewCount: reviews.length,
        analysis: aiResult.parsedJson || { raw: aiResult.text },
        aiMeta: {
          providerKey: aiResult.providerKey,
          modelId: aiResult.modelId,
          tier: aiResult.tier,
          redactedPiiCount: aiResult.redactedCount,
        },
      },
    });
  })
);

// 210. AI Business Insights (Staff - Anonymized KPI Summary Only)
aiRouter.post(
  '/business-insights',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.REPORTS_VIEW),
  validateBody(
    z.object({
      periodDays: z.number().int().min(7).max(90).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const periodDays = req.body.periodDays || 30;
    const from = new Date(Date.now() - periodDays * 86_400_000);

    const [ordersAgg, statusCounts, lowStockCount, topProducts] = await Promise.all([
      Order.aggregate([
        { $match: { createdAt: { $gte: from }, status: { $ne: 'cancelled' } } },
        {
          $group: {
            _id: null,
            ordersCount: { $sum: 1 },
            revenueBdt: { $sum: '$pricing.totalAmount' },
            avgOrderValueBdt: { $avg: '$pricing.totalAmount' },
          },
        },
      ]),
      Order.aggregate([
        { $match: { createdAt: { $gte: from } } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
      Product.countDocuments({ isActive: true, $expr: { $lte: ['$stock', '$lowStockThreshold'] } }),
      Product.find({ isActive: true }).sort({ soldCount: -1 }).limit(5).select('name.en soldCount stock regularPrice').lean(),
    ]);

    const anonymizedMetrics = {
      periodDays,
      revenueBdt: Math.round(ordersAgg[0]?.revenueBdt || 0),
      ordersCount: ordersAgg[0]?.ordersCount || 0,
      avgOrderValueBdt: Math.round(ordersAgg[0]?.avgOrderValueBdt || 0),
      statusBreakdown: statusCounts,
      lowStockSkusCount: lowStockCount,
      topProducts: topProducts.map((p) => ({
        name: p.name?.en,
        sold: p.soldCount,
        stock: p.stock,
        price: p.regularPrice,
      })),
    };

    const aiResult = await executeAiTask({
      featureKey: 'business_insights',
      taskType: 'insights',
      requireJson: true,
      variables: {
        periodDays,
        metricsJson: JSON.stringify(anonymizedMetrics),
      },
    });

    res.json({
      success: true,
      data: {
        metrics: anonymizedMetrics,
        insights: aiResult.parsedJson || { raw: aiResult.text },
        aiMeta: {
          providerKey: aiResult.providerKey,
          modelId: aiResult.modelId,
          tier: aiResult.tier,
          usage: aiResult.usage,
        },
      },
    });
  })
);
