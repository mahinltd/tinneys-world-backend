import { Router } from 'express';
import { z } from 'zod';
import { PERMISSIONS } from '../../config/roles';
import { optionalAuth, requireAuth, requirePermission } from '../../middleware/auth';
import { asyncHandler } from '../../middleware/errorHandler';
import { createRateLimiter } from '../../middleware/rateLimit';
import { requireDatabase, validateBody } from '../../middleware/validate';
import { Brand } from '../../models/Brand';
import { Category } from '../../models/Category';
import { SearchConfig } from '../../models/Cms';
import { SearchHistory } from '../../models/Communication';
import { Product } from '../../models/Product';
import { buildPagination } from '../../utils/slug';

export const searchRouter = Router();

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Advanced Filtering, Sorting & Bilingual Search with Smart Fallback (Sections 8 & 9)
searchRouter.get(
  '/',
  createRateLimiter('search'),
  requireDatabase,
  optionalAuth,
  asyncHandler(async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const { page, limit, skip } = buildPagination(req.query.page, req.query.limit);

    const filter: Record<string, unknown> = { isActive: true, visibility: 'public' };

    if (req.query.category) filter.categoryId = String(req.query.category);
    if (req.query.brand) filter.brandId = String(req.query.brand);
    if (req.query.inStock === 'true' || req.query.availability === 'in_stock') {
      filter.stock = { $gt: 0 };
    }
    if (req.query.freeDelivery === 'true') filter.freeDelivery = true;
    if (req.query.label) filter.labels = String(req.query.label);
    if (req.query.newArrival === 'true') filter.labels = 'new_arrival';
    if (req.query.bestSelling === 'true') filter.labels = 'best_seller';
    if (req.query.featured === 'true') filter.labels = 'featured';
    if (req.query.ratingMin) filter.ratingAverage = { $gte: Number(req.query.ratingMin) };
    if (req.query.discountMin) filter.discountPercent = { $gte: Number(req.query.discountMin) };
    if (req.query.color) {
      filter['variations.attributes.color'] = new RegExp(escapeRegex(String(req.query.color)), 'i');
    }
    if (req.query.size) {
      filter['variations.attributes.size'] = new RegExp(escapeRegex(String(req.query.size)), 'i');
    }
    if (req.query.minPrice || req.query.maxPrice) {
      const priceRange: Record<string, number> = {};
      if (req.query.minPrice) priceRange.$gte = Number(req.query.minPrice);
      if (req.query.maxPrice) priceRange.$lte = Number(req.query.maxPrice);
      filter.regularPrice = priceRange;
    }

    if (q) {
      const tokens = q.split(/\s+/).filter(Boolean).map((tok) => new RegExp(escapeRegex(tok), 'i'));
      filter.$and = tokens.map((rx) => ({
        $or: [
          { 'name.bn': rx },
          { 'name.en': rx },
          { sku: rx },
          { tags: rx },
        ],
      }));
    }

    const sortParam = String(req.query.sort || 'relevant');
    const sortMap: Record<string, Record<string, 1 | -1>> = {
      price_asc: { discountPrice: 1, regularPrice: 1 },
      price_desc: { discountPrice: -1, regularPrice: -1 },
      newest: { createdAt: -1 },
      oldest: { createdAt: 1 },
      best_selling: { soldCount: -1 },
      highest_rated: { ratingAverage: -1 },
      highest_discount: { discountPercent: -1 },
      relevant: { merchandisingPriority: -1, soldCount: -1 },
    };

    let products = await Product.find(filter)
      .populate('categoryId', 'name slug')
      .populate('brandId', 'name slug')
      .sort(sortMap[sortParam] || sortMap.relevant)
      .skip(skip)
      .limit(limit)
      .lean();

    let total = await Product.countDocuments(filter);
    let fallbackUsed = false;
    let fallbackReason: string | undefined;

    // Smart Search Fallback (Section 8): Never return dead empty "No product found" when query has partial/related matches!
    if (q && total === 0) {
      const cfg = await SearchConfig.findOne({ key: 'default' }).lean();
      const tokens = q.toLowerCase().split(/\s+/).filter((t) => t.length >= 2);
      const expandedKeywords = new Set<string>(tokens);

      for (const tok of tokens) {
        const synMatch = cfg?.synonyms?.find(
          (s) => s.keyword.toLowerCase() === tok || s.relatedKeywords.some((r) => r.toLowerCase() === tok)
        );
        if (synMatch) {
          expandedKeywords.add(synMatch.keyword);
          synMatch.relatedKeywords.forEach((rk) => expandedKeywords.add(rk));
        }
        // Typo tolerance: prefix match (e.g. A55 -> A5)
        if (tok.length >= 3) {
          expandedKeywords.add(tok.slice(0, -1));
        }
      }

      const orClauses = [...expandedKeywords].map((kw) => {
        const rx = new RegExp(escapeRegex(kw), 'i');
        return {
          $or: [{ 'name.bn': rx }, { 'name.en': rx }, { tags: rx }, { sku: rx }],
        };
      });

      const fallbackFilter: Record<string, unknown> = {
        isActive: true,
        visibility: 'public',
        ...(orClauses.length ? { $or: orClauses } : {}),
      };

      products = await Product.find(fallbackFilter)
        .populate('categoryId', 'name slug')
        .populate('brandId', 'name slug')
        .sort({ soldCount: -1, ratingAverage: -1 })
        .limit(limit)
        .lean();

      // Ultimate fallback: top popular/related items
      if (products.length === 0) {
        products = await Product.find({ isActive: true, visibility: 'public' })
          .sort({ soldCount: -1, merchandisingPriority: -1 })
          .limit(limit)
          .lean();
      }

      total = products.length;
      fallbackUsed = true;
      fallbackReason = 'smart_related_alternatives';
    }

    if (q) {
      SearchHistory.create({
        query: q,
        normalizedQuery: q.toLowerCase(),
        userId: req.auth?.userId,
        sessionId: req.cartSessionId,
        resultCount: total,
      }).catch(() => {});
    }

    res.json({
      success: true,
      data: products,
      meta: {
        query: q,
        fallbackUsed,
        fallbackReason,
        appliedSort: sortParam,
        shareableQueryParams: req.query,
      },
      pagination: { page, limit, total },
    });
  })
);

// Auto-suggest & Auto-complete (Bangla + English + Brands + Categories + Popular)
searchRouter.get(
  '/suggest',
  createRateLimiter('search'),
  requireDatabase,
  optionalAuth,
  asyncHandler(async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const cfg = await SearchConfig.findOne({ key: 'default' }).lean();

    if (!q) {
      const recent = req.auth || req.cartSessionId
        ? await SearchHistory.find(req.auth ? { userId: req.auth.userId } : { sessionId: req.cartSessionId })
            .sort({ createdAt: -1 })
            .limit(8)
            .distinct('query')
        : [];
      return res.json({
        success: true,
        data: {
          suggestions: [],
          popularSearches: cfg?.popularSearches || [],
          recommendedQueries: cfg?.recommendedQueries || [],
          recentSearches: recent,
        },
      });
    }

    const rx = new RegExp(escapeRegex(q), 'i');
    const [products, categories, brands] = await Promise.all([
      Product.find({
        isActive: true,
        visibility: 'public',
        $or: [{ 'name.bn': rx }, { 'name.en': rx }, { sku: rx }],
      })
        .select('name slug sku regularPrice discountPrice images')
        .limit(8)
        .lean(),
      Category.find({ isActive: true, $or: [{ 'name.bn': rx }, { 'name.en': rx }] })
        .select('name slug')
        .limit(5)
        .lean(),
      Brand.find({ isActive: true, $or: [{ 'name.bn': rx }, { 'name.en': rx }] })
        .select('name slug')
        .limit(5)
        .lean(),
    ]);

    res.json({
      success: true,
      data: {
        products,
        categories,
        brands,
        popularSearches: cfg?.popularSearches || [],
      },
    });
  })
);

// Admin Search Synonyms, Popular Searches & Ranking Config
searchRouter.get(
  '/admin/config',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CMS_MANAGE),
  asyncHandler(async (_req, res) => {
    const cfg = await SearchConfig.findOne({ key: 'default' }).lean();
    res.json({ success: true, data: cfg });
  })
);

searchRouter.put(
  '/admin/config',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.CMS_MANAGE),
  validateBody(
    z.object({
      synonyms: z.array(z.object({ keyword: z.string(), relatedKeywords: z.array(z.string()) })).optional(),
      popularSearches: z.array(z.string()).optional(),
      recommendedQueries: z.array(z.string()).optional(),
      rankingWeights: z
        .object({
          nameMatch: z.number(),
          skuMatch: z.number(),
          soldCount: z.number(),
          rating: z.number(),
        })
        .optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const cfg = await SearchConfig.findOneAndUpdate(
      { key: 'default' },
      { $set: req.body },
      { new: true, upsert: true }
    );
    res.json({ success: true, data: cfg });
  })
);
