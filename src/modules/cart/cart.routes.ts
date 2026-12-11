import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env';
import { optionalAuth, requireAuth } from '../../middleware/auth';
import { AppError, asyncHandler } from '../../middleware/errorHandler';
import { createRateLimiter } from '../../middleware/rateLimit';
import { requireDatabase, validateBody } from '../../middleware/validate';
import { Cart, ProductAlert, Wishlist } from '../../models/CartWishlistAlert';
import { SiteConfig } from '../../models/Cms';
import { Coupon, Offer } from '../../models/Marketing';
import { Product } from '../../models/Product';
import { calculatePricingBreakdown, type ApplicableOffer } from '../../utils/pricing';
import { generateRandomToken } from '../../utils/security';

export const cartRouter = Router();

function getCartSelector(req: import('express').Request) {
  if (req.auth?.userId) return { userId: req.auth.userId };
  if (req.cartSessionId) return { sessionId: req.cartSessionId };
  return null;
}

async function computeCartView(cart: InstanceType<typeof Cart> | null, division = 'Dhaka') {
  if (!cart || cart.items.length === 0) {
    return {
      items: [],
      couponCode: cart?.couponCode,
      pricing: calculatePricingBreakdown({
        items: [],
        delivery: { baseCharge: 0 },
      }),
    };
  }

  const productIds = cart.items.map((i) => i.productId);
  const [products, siteConfig, activeOffers] = await Promise.all([
    Product.find({ _id: { $in: productIds }, isActive: true }).lean(),
    SiteConfig.findOne({ key: 'default' }).lean(),
    Offer.find({ isActive: true, startDate: { $lte: new Date() }, endDate: { $gte: new Date() } }).lean(),
  ]);

  const productMap = new Map(products.map((p) => [String(p._id), p]));
  const pricedItems = [];
  const enrichedItems = [];

  for (const item of cart.items) {
    const prod = productMap.get(String(item.productId));
    if (!prod) continue;
    const variation = item.variationId
      ? prod.variations?.find((v) => String(v._id) === String(item.variationId))
      : undefined;

    const unitPrice = variation?.regularPrice ?? prod.regularPrice;
    const discountPrice = variation?.discountPrice ?? prod.discountPrice;

    pricedItems.push({
      productId: String(prod._id),
      categoryId: String(prod.categoryId),
      brandId: prod.brandId ? String(prod.brandId) : undefined,
      quantity: item.quantity,
      unitPrice,
      discountPrice,
      taxPercent: prod.taxPercent,
      freeDelivery: prod.freeDelivery,
    });

    enrichedItems.push({
      productId: prod._id,
      variationId: item.variationId,
      variationLabel: item.variationLabel,
      name: prod.name,
      slug: prod.slug,
      sku: variation?.sku || prod.sku,
      imageUrl: variation?.imageUrl || prod.images?.[0]?.url,
      quantity: item.quantity,
      customizations: item.customizations || [],
      unitPrice,
      discountPrice,
      availableStock: variation ? variation.stock : prod.stock,
    });
  }

  let couponObj = null;
  if (cart.couponCode) {
    const c = await Coupon.findOne({
      code: cart.couponCode.toUpperCase(),
      isActive: true,
      expiresAt: { $gt: new Date() },
    }).lean();
    if (c) {
      couponObj = {
        code: c.code,
        type: c.type,
        discountValue: c.discountValue,
        minPurchase: c.minPurchase,
        maxDiscount: c.maxDiscount,
        categoryIds: c.categoryIds?.map(String),
        productIds: c.productIds?.map(String),
      };
    }
  }

  const isDhaka = division.toLowerCase() === 'dhaka';
  const baseCharge = isDhaka
    ? siteConfig?.businessRules?.insideDhakaCharge ?? env.defaults.insideDhakaCharge
    : siteConfig?.businessRules?.outsideDhakaCharge ?? env.defaults.outsideDhakaCharge;

  const mappedOffers: ApplicableOffer[] = activeOffers.map((o) => ({
    id: String(o._id),
    name: o.name,
    type: o.type,
    priority: o.priority,
    stackable: o.stackable,
    discountMode: o.discountMode,
    discountValue: o.discountValue,
    buyQty: o.buyQty,
    getQty: o.getQty,
    tiers: o.tiers,
    minPurchase: o.minPurchase,
    maxDiscount: o.maxDiscount,
    productIds: o.productIds?.map(String),
    categoryIds: o.categoryIds?.map(String),
    brandIds: o.brandIds?.map(String),
    requiresCoupon: o.requiresCoupon,
  }));

  const pricing = calculatePricingBreakdown({
    items: pricedItems,
    offers: mappedOffers,
    coupon: couponObj,
    delivery: {
      baseCharge,
      freeDeliveryMinimum: siteConfig?.businessRules?.freeDeliveryMinOrderAmount || undefined,
    },
    defaultVatPercent: siteConfig?.businessRules?.vatPercent ?? env.defaults.vatPercent,
  });

  return {
    items: enrichedItems,
    couponCode: cart.couponCode,
    pricing,
  };
}

cartRouter.get(
  '/',
  requireDatabase,
  optionalAuth,
  asyncHandler(async (req, res) => {
    const selector = getCartSelector(req);
    const division = typeof req.query.division === 'string' ? req.query.division : 'Dhaka';
    if (!selector) {
      return res.json({ success: true, data: await computeCartView(null, division) });
    }
    const cart = await Cart.findOne(selector);
    res.json({ success: true, data: await computeCartView(cart, division) });
  })
);

cartRouter.post(
  '/items',
  requireDatabase,
  optionalAuth,
  validateBody(
    z.object({
      productId: z.string(),
      variationId: z.string().optional(),
      variationLabel: z.string().optional(),
      quantity: z.number().int().min(1).max(99).default(1),
      customizations: z
        .array(z.object({ key: z.string(), label: z.string(), value: z.string().max(300) }))
        .optional(),
      division: z.string().optional(),
      recoveryEmail: z.string().email().optional(),
      recoveryMobile: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    let sessionId = req.cartSessionId;
    if (!req.auth?.userId && !sessionId) {
      sessionId = `guest_${generateRandomToken(12)}`;
    }
    const selector = req.auth?.userId ? { userId: req.auth.userId } : { sessionId };

    const product = await Product.findOne({ _id: req.body.productId, isActive: true });
    if (!product) throw new AppError(404, 'NOT_FOUND', 'PRODUCT_NOT_FOUND');

    // Availability Control (Section 109)
    if (product.availabilityConfig?.status === 'temporarily_stopped') {
      throw new AppError(409, 'PRODUCT_TEMPORARILY_UNAVAILABLE', 'OUT_OF_STOCK', {
        reason: product.availabilityConfig.temporaryStopReason,
      });
    }
    if (req.body.division && product.availabilityConfig) {
      const divLower = req.body.division.trim().toLowerCase();
      if (
        product.availabilityConfig.blockedDivisions?.some((d) => d.toLowerCase() === divLower) ||
        (product.availabilityConfig.allowedDivisions?.length > 0 &&
          !product.availabilityConfig.allowedDivisions.some((d) => d.toLowerCase() === divLower))
      ) {
        throw new AppError(409, 'UNAVAILABLE_IN_LOCATION', 'UNAVAILABLE_IN_LOCATION');
      }
    }

    let cart = await Cart.findOne(selector);
    if (!cart) {
      cart = new Cart({
        ...(req.auth?.userId ? { userId: req.auth.userId } : { sessionId }),
        items: [],
      });
    }

    const existingIdx = cart.items.findIndex(
      (i) =>
        String(i.productId) === req.body.productId &&
        String(i.variationId || '') === String(req.body.variationId || '') &&
        !req.body.customizations?.length
    );

    if (existingIdx >= 0) {
      cart.items[existingIdx].quantity += req.body.quantity;
    } else {
      cart.items.push({
        productId: product._id,
        variationId: req.body.variationId,
        variationLabel: req.body.variationLabel,
        quantity: req.body.quantity,
        customizations: req.body.customizations || [],
        addedAt: new Date(),
      });
    }

    if (req.body.recoveryEmail) cart.recoveryEmail = req.body.recoveryEmail;
    if (req.body.recoveryMobile) cart.recoveryMobile = req.body.recoveryMobile;
    cart.lastActivityAt = new Date();
    await cart.save();

    res.status(201).json({
      success: true,
      sessionId,
      data: await computeCartView(cart),
    });
  })
);

cartRouter.patch(
  '/items',
  requireDatabase,
  optionalAuth,
  validateBody(
    z.object({
      productId: z.string(),
      variationId: z.string().optional(),
      newVariationId: z.string().optional(),
      quantity: z.number().int().min(0).max(99),
    })
  ),
  asyncHandler(async (req, res) => {
    const selector = getCartSelector(req);
    if (!selector) throw new AppError(400, 'VALIDATION_ERROR', 'CART_SESSION_REQUIRED');
    const cart = await Cart.findOne(selector);
    if (!cart) throw new AppError(404, 'NOT_FOUND', 'CART_NOT_FOUND');

    const idx = cart.items.findIndex(
      (i) =>
        String(i.productId) === req.body.productId &&
        String(i.variationId || '') === String(req.body.variationId || '')
    );
    if (idx < 0) throw new AppError(404, 'NOT_FOUND', 'CART_ITEM_NOT_FOUND');

    if (req.body.quantity === 0) {
      cart.items.splice(idx, 1);
    } else {
      cart.items[idx].quantity = req.body.quantity;
      if (req.body.newVariationId) {
        cart.items[idx].variationId = req.body.newVariationId;
      }
    }
    cart.lastActivityAt = new Date();
    await cart.save();

    res.json({ success: true, data: await computeCartView(cart) });
  })
);

cartRouter.post(
  '/apply-coupon',
  createRateLimiter('coupon'),
  requireDatabase,
  optionalAuth,
  validateBody(z.object({ code: z.string().min(2).max(40) })),
  asyncHandler(async (req, res) => {
    const selector = getCartSelector(req);
    if (!selector) throw new AppError(400, 'VALIDATION_ERROR', 'CART_SESSION_REQUIRED');

    const coupon = await Coupon.findOne({
      code: req.body.code.trim().toUpperCase(),
      isActive: true,
      expiresAt: { $gt: new Date() },
    });
    if (!coupon) throw new AppError(400, 'COUPON_INVALID', 'COUPON_INVALID');
    if (coupon.usageLimit && coupon.usedCount >= coupon.usageLimit) {
      throw new AppError(400, 'COUPON_INVALID', 'COUPON_USAGE_EXCEEDED');
    }

    const cart = await Cart.findOneAndUpdate(
      selector,
      { $set: { couponCode: coupon.code, lastActivityAt: new Date() } },
      { new: true }
    );
    if (!cart) throw new AppError(404, 'NOT_FOUND', 'CART_NOT_FOUND');

    res.json({ success: true, data: await computeCartView(cart) });
  })
);

cartRouter.get(
  '/available-coupons',
  requireDatabase,
  optionalAuth,
  asyncHandler(async (req, res) => {
    const selector = getCartSelector(req);
    const cart = selector ? await Cart.findOne(selector) : null;
    const view = await computeCartView(cart);
    const workingSubtotal = Math.max(
      0,
      view.pricing.subtotal - view.pricing.itemDiscount - view.pricing.offerDiscount
    );

    const coupons = await Coupon.find({
      isActive: true,
      expiresAt: { $gt: new Date() },
    })
      .select('code type discountValue minPurchase maxDiscount expiresAt usageLimit usedCount')
      .lean();

    const suggestions = coupons
      .filter((c) => !c.usageLimit || c.usedCount < c.usageLimit)
      .map((c) => {
        const eligible = !c.minPurchase || workingSubtotal >= c.minPurchase;
        let estimatedSavings = 0;
        if (c.type === 'free_shipping') {
          estimatedSavings = view.pricing.deliveryCharge;
        } else if (c.type === 'fixed') {
          estimatedSavings = Math.min(c.discountValue, workingSubtotal);
        } else {
          estimatedSavings = Math.round(((workingSubtotal * c.discountValue) / 100) * 100) / 100;
          if (c.maxDiscount) estimatedSavings = Math.min(estimatedSavings, c.maxDiscount);
        }
        return {
          code: c.code,
          type: c.type,
          discountValue: c.discountValue,
          minPurchase: c.minPurchase,
          eligible,
          estimatedSavings: eligible ? estimatedSavings : 0,
          expiresAt: c.expiresAt,
        };
      })
      .sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.estimatedSavings - a.estimatedSavings);

    res.json({ success: true, data: suggestions });
  })
);

cartRouter.delete(
  '/clear',
  requireDatabase,
  optionalAuth,
  asyncHandler(async (req, res) => {
    const selector = getCartSelector(req);
    if (selector) {
      await Cart.updateOne(selector, { $set: { items: [], couponCode: undefined } });
    }
    res.json({ success: true, message: 'Cart cleared' });
  })
);

// --- Multiple Wishlists & Sharing (Section 11) ---
cartRouter.get(
  '/wishlists',
  requireDatabase,
  requireAuth,
  asyncHandler(async (req, res) => {
    const lists = await Wishlist.find({ userId: req.auth!.userId })
      .populate('productIds', 'name slug regularPrice discountPrice images stock')
      .lean();
    res.json({ success: true, data: lists });
  })
);

cartRouter.post(
  '/wishlists',
  requireDatabase,
  requireAuth,
  validateBody(
    z.object({
      name: z.string().min(1).max(80).default('My Wishlist'),
      isPublic: z.boolean().optional(),
      productId: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const list = await Wishlist.create({
      userId: req.auth!.userId,
      name: req.body.name,
      isPublic: Boolean(req.body.isPublic),
      shareToken: generateRandomToken(8),
      productIds: req.body.productId ? [req.body.productId] : [],
    });
    res.status(201).json({ success: true, data: list });
  })
);

cartRouter.post(
  '/wishlists/:wishlistId/items',
  requireDatabase,
  requireAuth,
  validateBody(z.object({ productId: z.string() })),
  asyncHandler(async (req, res) => {
    const updated = await Wishlist.findOneAndUpdate(
      { _id: req.params.wishlistId, userId: req.auth!.userId },
      { $addToSet: { productIds: req.body.productId } },
      { new: true }
    );
    if (!updated) throw new AppError(404, 'NOT_FOUND', 'WISHLIST_NOT_FOUND');
    res.json({ success: true, data: updated });
  })
);

cartRouter.delete(
  '/wishlists/:wishlistId/items/:productId',
  requireDatabase,
  requireAuth,
  asyncHandler(async (req, res) => {
    const updated = await Wishlist.findOneAndUpdate(
      { _id: req.params.wishlistId, userId: req.auth!.userId },
      { $pull: { productIds: req.params.productId } },
      { new: true }
    );
    if (!updated) throw new AppError(404, 'NOT_FOUND', 'WISHLIST_NOT_FOUND');
    res.json({ success: true, data: updated });
  })
);

cartRouter.post(
  '/wishlists/:wishlistId/move-to-cart',
  requireDatabase,
  requireAuth,
  validateBody(z.object({ productId: z.string() })),
  asyncHandler(async (req, res) => {
    await Wishlist.updateOne(
      { _id: req.params.wishlistId, userId: req.auth!.userId },
      { $pull: { productIds: req.body.productId } }
    );
    let cart = await Cart.findOne({ userId: req.auth!.userId });
    if (!cart) cart = new Cart({ userId: req.auth!.userId, items: [] });
    cart.items.push({ productId: req.body.productId, quantity: 1, addedAt: new Date() });
    await cart.save();
    res.json({ success: true, data: await computeCartView(cart) });
  })
);

cartRouter.get(
  '/wishlists/shared/:shareToken',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const list = await Wishlist.findOne({ shareToken: req.params.shareToken, isPublic: true })
      .populate('productIds', 'name slug regularPrice discountPrice images stock')
      .lean();
    if (!list) throw new AppError(404, 'NOT_FOUND', 'SHARED_WISHLIST_NOT_FOUND');
    res.json({ success: true, data: list });
  })
);

// --- Back in Stock & Price Drop Subscriptions (Sections 55-56) ---
cartRouter.post(
  '/alerts/subscribe',
  requireDatabase,
  optionalAuth,
  validateBody(
    z.object({
      type: z.enum(['back_in_stock', 'price_drop']),
      productId: z.string(),
      variationId: z.string().optional(),
      email: z.string().email().optional(),
      mobile: z.string().optional(),
      targetPrice: z.number().min(0).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    if (!req.auth && !req.body.email && !req.body.mobile) {
      throw new AppError(400, 'VALIDATION_ERROR', 'CONTACT_REQUIRED_FOR_ALERT');
    }
    const alert = await ProductAlert.create({
      ...req.body,
      userId: req.auth?.userId,
    });
    res.status(201).json({ success: true, data: alert });
  })
);
