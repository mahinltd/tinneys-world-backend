import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env';
import { t } from '../../config/i18n';
import { PERMISSIONS } from '../../config/roles';
import { optionalAuth, requireAuth, requirePermission } from '../../middleware/auth';
import { AppError, asyncHandler } from '../../middleware/errorHandler';
import { createRateLimiter } from '../../middleware/rateLimit';
import { requireDatabase, validateBody } from '../../middleware/validate';
import { Cart } from '../../models/CartWishlistAlert';
import { SiteConfig } from '../../models/Cms';
import { DeliveryChargeRule, CourierShipment } from '../../models/Courier';
import { StockMovement } from '../../models/Inventory';
import { Campaign, Coupon, FlashSale, FreeDeliveryRule, GiftCard, LoyaltyLedger, Offer } from '../../models/Marketing';
import { WarrantyRecord } from '../../models/Operations';
import { ORDER_STATUSES, Order, ReturnRequest, VERIFICATION_STATES, type IOrder } from '../../models/Order';
import { Product } from '../../models/Product';
import { User } from '../../models/User';
import { buildCsv } from '../../utils/csv';
import { calculatePricingBreakdown, type ApplicableOffer } from '../../utils/pricing';
import { assessOrderRisk } from '../../utils/riskScore';
import { generateRandomToken } from '../../utils/security';
import { estimateDeliveryWindow } from '../../utils/skuAndEta';
import { buildPagination } from '../../utils/slug';
import { dispatchEventNotification, emitWebhookEvent, recordAuditLog } from '../shared/auditAndNotify';
import { generateOrderInvoicePdf, type InvoiceType } from './invoiceGenerator';

export const ordersRouter = Router();

const CALL_WINDOW_LABELS_BN: Record<string, string> = {
  morning: 'সকাল',
  noon: 'দুপুর',
  afternoon: 'বিকেল',
  evening: 'সন্ধ্যা',
  night: 'রাত',
  specific_time: 'নির্দিষ্ট সময়',
  custom: 'কাস্টম নোট',
};

const checkoutItemSchema = z.object({
  productId: z.string(),
  variationId: z.string().optional(),
  variationLabel: z.string().optional(),
  quantity: z.number().int().min(1).max(99),
  flashSaleId: z.string().optional(),
  customizations: z
    .array(z.object({ key: z.string(), label: z.string(), value: z.string().max(300) }))
    .optional(),
});

const checkoutSummarySchema = z.object({
  items: z.array(checkoutItemSchema).min(1),
  couponCode: z.string().optional(),
  giftCardCode: z.string().optional(),
  loyaltyPointsToRedeem: z.number().int().min(0).max(1_000_000).optional(),
  division: z.string().default('Dhaka'),
  district: z.string().optional(),
  upazila: z.string().optional(),
  customerMobile: z.string().optional(),
});

async function buildCheckoutPricing(params: {
  items: Array<{
    productId: string;
    variationId?: string;
    variationLabel?: string;
    quantity: number;
    flashSaleId?: string;
    customizations?: Array<{ key: string; label: string; value: string }>;
  }>;
  couponCode?: string;
  giftCardCode?: string;
  loyaltyPointsToRedeem?: number;
  division: string;
  district?: string;
  upazila?: string;
  userId?: string;
  customerMobile?: string;
}) {
  const [products, siteConfig, activeOffers, deliveryRules, freeRules] = await Promise.all([
    Product.find({ _id: { $in: params.items.map((i) => i.productId) }, isActive: true }).lean(),
    SiteConfig.findOne({ key: 'default' }).lean(),
    Offer.find({ isActive: true, startDate: { $lte: new Date() }, endDate: { $gte: new Date() } }).lean(),
    DeliveryChargeRule.find({ isActive: true }).sort({ priority: 1 }).lean(),
    FreeDeliveryRule.find({ isActive: true }).lean(),
  ]);

  const productMap = new Map(products.map((p) => [String(p._id), p]));
  const pricedItems = [];
  const orderItems = [];
  let totalWeightKg = 0;

  for (const reqItem of params.items) {
    const prod = productMap.get(reqItem.productId);
    if (!prod) {
      throw new AppError(404, 'NOT_FOUND', 'PRODUCT_NOT_FOUND', { productId: reqItem.productId });
    }
    // Availability control check (Section 109)
    if (prod.availabilityConfig?.status === 'temporarily_stopped') {
      throw new AppError(409, 'PRODUCT_TEMPORARILY_UNAVAILABLE', 'OUT_OF_STOCK', {
        productId: reqItem.productId,
        reason: prod.availabilityConfig.temporaryStopReason,
      });
    }
    const divLower = params.division.trim().toLowerCase();
    if (
      prod.availabilityConfig?.blockedDivisions?.some((d) => d.toLowerCase() === divLower) ||
      (prod.availabilityConfig?.allowedDivisions &&
        prod.availabilityConfig.allowedDivisions.length > 0 &&
        !prod.availabilityConfig.allowedDivisions.some((d) => d.toLowerCase() === divLower))
    ) {
      throw new AppError(409, 'UNAVAILABLE_IN_LOCATION', 'UNAVAILABLE_IN_LOCATION', {
        productId: reqItem.productId,
        division: params.division,
      });
    }

    const variation = reqItem.variationId
      ? prod.variations?.find((v) => String(v._id) === reqItem.variationId)
      : undefined;

    const availableStock = variation ? variation.stock : prod.stock;
    if (availableStock < reqItem.quantity && !prod.availabilityConfig?.allowPreorder) {
      throw new AppError(409, 'OUT_OF_STOCK', 'OUT_OF_STOCK', {
        productId: reqItem.productId,
        availableStock,
      });
    }

    let unitPrice = variation?.regularPrice ?? prod.regularPrice;
    let discountPrice = variation?.discountPrice ?? prod.discountPrice;

    // Apply Flash Sale special price if active
    if (reqItem.flashSaleId) {
      const now = new Date();
      const fs = await FlashSale.findOne({
        _id: reqItem.flashSaleId,
        isActive: true,
        startTime: { $lte: now },
        endTime: { $gte: now },
      }).lean();
      const fsItem = fs?.items.find((fi) => String(fi.productId) === String(prod._id));
      if (fsItem && fsItem.soldCount + reqItem.quantity <= fsItem.stockLimit) {
        discountPrice = fsItem.specialPrice;
      }
    }

    const effectiveUnit = discountPrice !== undefined && discountPrice < unitPrice ? discountPrice : unitPrice;
    const itemWeight = (variation?.weightKg ?? prod.weightKg ?? 0.5) * reqItem.quantity;
    totalWeightKg += itemWeight;

    pricedItems.push({
      productId: String(prod._id),
      categoryId: String(prod.categoryId),
      brandId: prod.brandId ? String(prod.brandId) : undefined,
      quantity: reqItem.quantity,
      unitPrice,
      discountPrice,
      taxPercent: prod.taxPercent,
      freeDelivery: prod.freeDelivery,
    });

    orderItems.push({
      productId: prod._id,
      variationId: variation?._id,
      sku: variation?.sku || prod.sku,
      name: prod.name,
      variationLabel: reqItem.variationLabel,
      quantity: reqItem.quantity,
      unitPrice,
      discountPrice,
      costPrice: variation?.costPrice ?? prod.costPrice ?? 0,
      lineTotal: Math.round(effectiveUnit * reqItem.quantity * 100) / 100,
      imageUrl: variation?.imageUrl || prod.images?.[0]?.url,
      flashSaleId: reqItem.flashSaleId,
      customizations: reqItem.customizations || [],
    });
  }

  // Coupon validation
  let couponDoc = null;
  if (params.couponCode) {
    couponDoc = await Coupon.findOne({
      code: params.couponCode.trim().toUpperCase(),
      isActive: true,
      expiresAt: { $gt: new Date() },
    }).lean();
    if (!couponDoc) {
      throw new AppError(400, 'COUPON_INVALID', 'COUPON_INVALID');
    }
    if (couponDoc.usageLimit && couponDoc.usedCount >= couponDoc.usageLimit) {
      throw new AppError(400, 'COUPON_INVALID', 'COUPON_LIMIT_REACHED');
    }
  }

  // Check first order / returning customer status
  const prevOrdersCount = params.userId
    ? await Order.countDocuments({ userId: params.userId, status: { $ne: 'cancelled' } })
    : params.customerMobile
    ? await Order.countDocuments({ 'customer.mobile': params.customerMobile, status: { $ne: 'cancelled' } })
    : 0;

  // Resolve Delivery Rule
  const matchedDelivery = deliveryRules.find(
    (r) =>
      (!r.upazila || r.upazila.toLowerCase() === (params.upazila || '').toLowerCase()) &&
      (!r.district || r.district.toLowerCase() === (params.district || '').toLowerCase()) &&
      (!r.division || r.division.toLowerCase() === params.division.toLowerCase())
  );

  const isDhaka = params.division.toLowerCase() === 'dhaka';
  const baseCharge =
    matchedDelivery?.baseCharge ??
    (isDhaka
      ? siteConfig?.businessRules?.insideDhakaCharge ?? env.defaults.insideDhakaCharge
      : siteConfig?.businessRules?.outsideDhakaCharge ?? env.defaults.outsideDhakaCharge);

  const isFreeArea = freeRules.some(
    (r) =>
      r.ruleType === 'area' &&
      (r.divisions?.includes(params.division) ||
        (params.district && r.districts?.includes(params.district)) ||
        (params.upazila && r.upazilas?.includes(params.upazila)))
  );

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

  let giftCardAvailableBalance = 0;
  let normalizedGiftCardCode: string | undefined;
  if (params.giftCardCode) {
    const gc = await GiftCard.findOne({
      code: params.giftCardCode.trim().toUpperCase(),
      isActive: true,
    }).lean();
    if (!gc || gc.balanceAmount <= 0) {
      throw new AppError(400, 'GIFT_CARD_INVALID', 'GIFT_CARD_INVALID');
    }
    if (gc.expiresAt && gc.expiresAt <= new Date()) {
      throw new AppError(400, 'GIFT_CARD_EXPIRED', 'GIFT_CARD_EXPIRED');
    }
    if (gc.assignedUserId && String(gc.assignedUserId) !== params.userId) {
      throw new AppError(403, 'FORBIDDEN', 'GIFT_CARD_NOT_ASSIGNED_TO_USER');
    }
    giftCardAvailableBalance = gc.balanceAmount;
    normalizedGiftCardCode = gc.code;
  }

  let validatedLoyaltyPoints = 0;
  if (params.loyaltyPointsToRedeem && params.loyaltyPointsToRedeem > 0) {
    if (!params.userId) {
      throw new AppError(401, 'UNAUTHORIZED', 'LOGIN_REQUIRED_FOR_LOYALTY');
    }
    const customerUser = await User.findById(params.userId).select('loyaltyPoints').lean();
    if (!customerUser || customerUser.loyaltyPoints < params.loyaltyPointsToRedeem) {
      throw new AppError(400, 'VALIDATION_ERROR', 'INSUFFICIENT_LOYALTY_POINTS');
    }
    validatedLoyaltyPoints = params.loyaltyPointsToRedeem;
  }

  const pricing = calculatePricingBreakdown({
    items: pricedItems,
    offers: mappedOffers,
    coupon: couponDoc
      ? {
          code: couponDoc.code,
          type: couponDoc.type,
          discountValue: couponDoc.discountValue,
          minPurchase: couponDoc.minPurchase,
          maxDiscount: couponDoc.maxDiscount,
          categoryIds: couponDoc.categoryIds?.map(String),
          productIds: couponDoc.productIds?.map(String),
        }
      : null,
    delivery: {
      baseCharge,
      freeDeliveryMinimum: siteConfig?.businessRules?.freeDeliveryMinOrderAmount || undefined,
      isFreeDeliveryArea: isFreeArea,
      weightKg: totalWeightKg,
      extraWeightChargePerKg: matchedDelivery?.extraChargePerKg || 0,
    },
    defaultVatPercent: siteConfig?.businessRules?.vatPercent ?? env.defaults.vatPercent,
    isFirstOrder: prevOrdersCount === 0,
    isReturningCustomer: prevOrdersCount > 0,
    loyaltyPointsToRedeem: validatedLoyaltyPoints,
    loyaltyPointValueBdt: 1,
    giftCardAvailableBalance,
  });

  return { pricing, orderItems, siteConfig, giftCardCode: normalizedGiftCardCode };
}

// --- Checkout Summary Preview (Section 25) ---
ordersRouter.post(
  '/summary',
  createRateLimiter('checkout'),
  requireDatabase,
  optionalAuth,
  validateBody(checkoutSummarySchema),
  asyncHandler(async (req, res) => {
    const { pricing, orderItems } = await buildCheckoutPricing({
      ...req.body,
      userId: req.auth?.userId,
    });
    const estimatedDelivery = estimateDeliveryWindow({
      division: req.body.division,
      district: req.body.district,
    });
    res.json({
      success: true,
      callPreferencePrompt: t('CALL_PREFERENCE_PROMPT', req.lang || 'bn'),
      data: {
        items: orderItems,
        pricing,
        estimatedDelivery,
        currency: env.defaults.currency,
      },
    });
  })
);

// --- Guest & Customer Checkout Order Submission (Sections 21, 24, 26-28) ---
const placeOrderSchema = z.object({
  items: z.array(checkoutItemSchema).min(1),
  couponCode: z.string().optional(),
  giftCardCode: z.string().optional(),
  loyaltyPointsToRedeem: z.number().int().min(0).max(1_000_000).optional(),
  paymentMethod: z.enum(['cod', 'bkash', 'nagad', 'rocket', 'sslcommerz', 'aamarpay']).default('cod'),
  customer: z.object({
    name: z.string().min(2).max(120),
    mobile: z.string().min(10).max(20),
    email: z.string().email().optional(),
  }),
  shippingAddress: z.object({
    division: z.string().min(2),
    district: z.string().min(2),
    upazila: z.string().min(2),
    unionOrWard: z.string().optional(),
    postOffice: z.string().optional(),
    villageOrArea: z.string().optional(),
    houseOrRoad: z.string().optional(),
    fullAddress: z.string().min(5).max(500),
    additionalInstructions: z.string().max(500).optional(),
  }),
  callPreference: z
    .object({
      preferredWindow: z
        .enum(['morning', 'noon', 'afternoon', 'evening', 'night', 'specific_time', 'custom'])
        .default('morning'),
      specificTime: z.string().max(60).optional(),
      customNote: z.string().max(300).optional(),
    })
    .optional(),
  utm: z
    .object({
      source: z.string().max(80).optional(),
      medium: z.string().max(80).optional(),
      campaign: z.string().max(120).optional(),
      referrer: z.string().max(250).optional(),
    })
    .optional(),
  deviceFingerprint: z.string().max(150).optional(),
  idempotencyKey: z.string().max(120).optional(),
});

ordersRouter.post(
  '/',
  createRateLimiter('orderSubmit'),
  requireDatabase,
  optionalAuth,
  validateBody(placeOrderSchema),
  asyncHandler(async (req, res) => {
    const idempotencyKey =
      (req.headers['idempotency-key'] as string | undefined) || req.body.idempotencyKey;

    if (idempotencyKey) {
      const existing = await Order.findOne({ idempotencyKey }).lean();
      if (existing) {
        return res.status(200).json({ success: true, idempotentReplay: true, data: existing });
      }
    }

    const { pricing, orderItems, siteConfig, giftCardCode } = await buildCheckoutPricing({
      items: req.body.items,
      couponCode: req.body.couponCode,
      giftCardCode: req.body.giftCardCode,
      loyaltyPointsToRedeem: req.body.loyaltyPointsToRedeem,
      division: req.body.shippingAddress.division,
      district: req.body.shippingAddress.district,
      upazila: req.body.shippingAddress.upazila,
      userId: req.auth?.userId,
      customerMobile: req.body.customer.mobile,
    });

    // Atomic Stock, Flash Sale, Gift Card & Loyalty Reservation (Sections 17, 29, 79, 86)
    const reservedSnapshots: Array<{ productId: string; variationId?: string; qty: number; flashSaleId?: string }> = [];
    let deductedGiftCard: { code: string; amount: number } | null = null;
    let deductedLoyaltyPoints: { userId: string; points: number } | null = null;
    let order: IOrder;

    try {
      for (const item of orderItems) {
        if (item.variationId) {
          const updated = await Product.findOneAndUpdate(
            {
              _id: item.productId,
              'variations._id': item.variationId,
              'variations.stock': { $gte: item.quantity },
            },
            {
              $inc: {
                'variations.$.stock': -item.quantity,
                'variations.$.reservedStock': item.quantity,
                soldCount: item.quantity,
              },
            },
            { new: true }
          );
          if (!updated) {
            throw new AppError(409, 'OUT_OF_STOCK', 'OUT_OF_STOCK', { sku: item.sku });
          }
        } else {
          const updated = await Product.findOneAndUpdate(
            { _id: item.productId, stock: { $gte: item.quantity } },
            {
              $inc: {
                stock: -item.quantity,
                reservedStock: item.quantity,
                soldCount: item.quantity,
              },
            },
            { new: true }
          );
          if (!updated) {
            throw new AppError(409, 'OUT_OF_STOCK', 'OUT_OF_STOCK', { sku: item.sku });
          }
          await StockMovement.create({
            productId: item.productId,
            sku: item.sku,
            type: 'order_reserve',
            quantityDelta: -item.quantity,
            previousStock: updated.stock + item.quantity,
            newStock: updated.stock,
            referenceType: 'order_checkout',
          });
        }

        let flashReserved = false;
        if (item.flashSaleId) {
          const fsRes = await FlashSale.findOneAndUpdate(
            {
              _id: item.flashSaleId,
              isActive: true,
              items: {
                $elemMatch: {
                  productId: item.productId,
                  $expr: { $lte: [{ $add: ['$soldCount', item.quantity] }, '$stockLimit'] },
                },
              },
            },
            { $inc: { 'items.$.soldCount': item.quantity } }
          );
          if (!fsRes) {
            // Roll back this product's stock before throwing
            reservedSnapshots.push({
              productId: String(item.productId),
              variationId: item.variationId ? String(item.variationId) : undefined,
              qty: item.quantity,
            });
            throw new AppError(409, 'OUT_OF_STOCK', 'FLASH_SALE_LIMIT_EXCEEDED');
          }
          flashReserved = true;
        }

        reservedSnapshots.push({
          productId: String(item.productId),
          variationId: item.variationId ? String(item.variationId) : undefined,
          qty: item.quantity,
          flashSaleId: flashReserved && item.flashSaleId ? String(item.flashSaleId) : undefined,
        });
      }

      if (giftCardCode && pricing.giftCardDiscount > 0) {
        const gcDeducted = await GiftCard.findOneAndUpdate(
          { code: giftCardCode, isActive: true, balanceAmount: { $gte: pricing.giftCardDiscount } },
          { $inc: { balanceAmount: -pricing.giftCardDiscount } }
        );
        if (!gcDeducted) {
          throw new AppError(409, 'GIFT_CARD_INVALID', 'GIFT_CARD_INVALID');
        }
        deductedGiftCard = { code: giftCardCode, amount: pricing.giftCardDiscount };
      }

      if (req.auth?.userId && pricing.loyaltyPointsUsed > 0) {
        const lpDeducted = await User.findOneAndUpdate(
          { _id: req.auth.userId, loyaltyPoints: { $gte: pricing.loyaltyPointsUsed } },
          { $inc: { loyaltyPoints: -pricing.loyaltyPointsUsed } }
        );
        if (!lpDeducted) {
          throw new AppError(409, 'VALIDATION_ERROR', 'INSUFFICIENT_LOYALTY_POINTS');
        }
        deductedLoyaltyPoints = { userId: req.auth.userId, points: pricing.loyaltyPointsUsed };
      }

      // Fake Order Prevention Risk Assessment (Section 28 - no OTP)
      const now = Date.now();
      const [recentMobileCount, recentIpCount, duplicateMatch, failedDeliveryCount, successDeliveryCount] =
        await Promise.all([
          Order.countDocuments({
            'customer.mobile': req.body.customer.mobile,
            createdAt: { $gte: new Date(now - 24 * 3600_000) },
          }),
          Order.countDocuments({
            'riskAssessment.ipAddress': req.ip,
            createdAt: { $gte: new Date(now - 3600_000) },
          }),
          Order.exists({
            'customer.mobile': req.body.customer.mobile,
            'pricing.totalAmount': pricing.totalAmount,
            createdAt: { $gte: new Date(now - 10 * 60_000) },
          }),
          Order.countDocuments({
            'customer.mobile': req.body.customer.mobile,
            status: 'returned',
          }),
          Order.countDocuments({
            'customer.mobile': req.body.customer.mobile,
            status: 'delivered',
          }),
        ]);

      const risk = assessOrderRisk({
        duplicateOrderInWindow: Boolean(duplicateMatch),
        recentOrdersSameMobile24h: recentMobileCount,
        recentOrdersSameIp1h: recentIpCount,
        previousFailedDeliveries: failedDeliveryCount,
        previousSuccessfulDeliveries: successDeliveryCount,
        orderTotalBdt: pricing.totalAmount,
        isGuestCheckout: !req.auth,
        addressIncompleteOrSuspicious: req.body.shippingAddress.fullAddress.trim().length < 8,
        highValueCodThresholdBdt: siteConfig?.businessRules?.highValueCodThresholdBdt ?? 15000,
      });

      const seqToken = generateRandomToken(3).toUpperCase();
      const datePart = new Date().toISOString().slice(0, 10).replaceAll('-', '');
      const orderNumber = `TW-${datePart}-${seqToken}`;
      const invoiceNumber = `INV-${datePart}-${seqToken}`;

      const initialStatus =
        siteConfig?.businessRules?.manualVerificationRequired !== false || risk.requiresManualReview
          ? 'pending_verification'
          : 'new_order';

      const prefWindow = req.body.callPreference?.preferredWindow || 'morning';
      const estimatedDelivery = estimateDeliveryWindow({
        division: req.body.shippingAddress.division,
        district: req.body.shippingAddress.district,
      });

      order = await Order.create({
        orderNumber,
        invoiceNumber,
        userId: req.auth?.userId,
        isGuest: !req.auth,
        guestSessionId: req.cartSessionId,
        customer: req.body.customer,
        shippingAddress: req.body.shippingAddress,
        callPreference: {
          preferredWindow: prefWindow,
          preferredWindowLabelBn: CALL_WINDOW_LABELS_BN[prefWindow],
          specificTime: req.body.callPreference?.specificTime,
          customNote: req.body.callPreference?.customNote,
        },
        items: orderItems,
        pricing: {
          ...pricing,
          couponCode: req.body.couponCode?.trim().toUpperCase(),
          giftCardCode,
          currency: env.defaults.currency,
        },
        payment: {
          method: req.body.paymentMethod,
          status: pricing.totalAmount === 0 ? 'paid' : 'pending',
          paidAmount: pricing.totalAmount === 0 ? pricing.giftCardDiscount + pricing.loyaltyDiscount : 0,
        },
        status: initialStatus,
        estimatedDelivery,
        utm: req.body.utm,
        statusHistory: [
          {
            status: initialStatus,
            note: risk.requiresManualReview ? 'Flagged for manual verification by risk engine' : 'Order placed',
            changedAt: new Date(),
          },
        ],
        manualVerification: {
          state: 'pending_calls',
          callAttempts: [],
        },
        riskAssessment: {
          ...risk,
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'],
          deviceFingerprint: req.body.deviceFingerprint,
        },
        idempotencyKey,
      });
    } catch (err) {
      // Compensating rollback for reserved stock, flash sale counts, gift card, and loyalty points
      for (const snap of reservedSnapshots) {
        if (snap.variationId) {
          await Product.updateOne(
            { _id: snap.productId, 'variations._id': snap.variationId },
            { $inc: { 'variations.$.stock': snap.qty, 'variations.$.reservedStock': -snap.qty, soldCount: -snap.qty } }
          ).catch(() => {});
        } else {
          await Product.updateOne(
            { _id: snap.productId },
            { $inc: { stock: snap.qty, reservedStock: -snap.qty, soldCount: -snap.qty } }
          ).catch(() => {});
        }
        if (snap.flashSaleId) {
          await FlashSale.updateOne(
            { _id: snap.flashSaleId, 'items.productId': snap.productId },
            { $inc: { 'items.$.soldCount': -snap.qty } }
          ).catch(() => {});
        }
      }
      if (deductedGiftCard) {
        await GiftCard.updateOne(
          { code: deductedGiftCard.code },
          { $inc: { balanceAmount: deductedGiftCard.amount } }
        ).catch(() => {});
      }
      if (deductedLoyaltyPoints) {
        await User.updateOne(
          { _id: deductedLoyaltyPoints.userId },
          { $inc: { loyaltyPoints: deductedLoyaltyPoints.points } }
        ).catch(() => {});
      }
      throw err;
    }

    if (deductedLoyaltyPoints) {
      await LoyaltyLedger.create({
        userId: deductedLoyaltyPoints.userId,
        orderId: order._id,
        pointsDelta: -deductedLoyaltyPoints.points,
        type: 'redeem',
        description: `Redeemed on order ${order.orderNumber}`,
      });
    }

    // Update coupon usage count if applied
    if (req.body.couponCode && pricing.couponDiscount > 0) {
      await Coupon.updateOne(
        { code: req.body.couponCode.trim().toUpperCase() },
        { $inc: { usedCount: 1 } }
      ).catch(() => {});
    }

    // Clear customer cart if exists
    if (req.auth?.userId || req.cartSessionId) {
      await Cart.updateOne(
        req.auth?.userId ? { userId: req.auth.userId } : { sessionId: req.cartSessionId },
        { $set: { items: [], couponCode: undefined } }
      ).catch(() => {});
    }

    // Dispatch multi-channel notifications + webhook asynchronously
    dispatchEventNotification({
      eventKey: 'order_received',
      userId: req.auth?.userId,
      email: order.customer.email,
      mobile: order.customer.mobile,
      lang: req.lang || 'bn',
      vars: { orderNumber: order.orderNumber },
      data: { orderNumber: order.orderNumber },
    }).catch(() => {});

    emitWebhookEvent('order.created', {
      orderNumber: order.orderNumber,
      totalAmount: order.pricing.totalAmount,
      status: order.status,
    }).catch(() => {});

    // Update campaign performance metrics if attributed via UTM campaign (Section 149)
    if (req.body.utm?.campaign) {
      await Campaign.updateOne(
        { slug: req.body.utm.campaign.toLowerCase() },
        { $inc: { 'metrics.ordersCount': 1, 'metrics.revenue': order.pricing.totalAmount } }
      ).catch(() => {});
    }

    res.status(201).json({
      success: true,
      message: t('ORDER_PLACED', req.lang || 'bn'),
      data: order,
    });
  })
);

// --- Customer Order History & Public Tracking ---
ordersRouter.get(
  '/my-orders',
  requireDatabase,
  requireAuth,
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = buildPagination(req.query.page, req.query.limit);
    const [orders, total] = await Promise.all([
      Order.find({ userId: req.auth!.userId }).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      Order.countDocuments({ userId: req.auth!.userId }),
    ]);
    res.json({ success: true, data: orders, pagination: { page, limit, total } });
  })
);

ordersRouter.get(
  '/track/:orderNumber',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const mobile = typeof req.query.mobile === 'string' ? req.query.mobile.trim() : undefined;
    const order = await Order.findOne({ orderNumber: req.params.orderNumber }).lean();
    if (!order) throw new AppError(404, 'NOT_FOUND', 'ORDER_NOT_FOUND');

    // Protect PII on public tracking unless mobile matches or staff is authenticated
    if (mobile && order.customer.mobile !== mobile) {
      throw new AppError(403, 'FORBIDDEN', 'MOBILE_MISMATCH');
    }

    res.json({
      success: true,
      data: {
        orderNumber: order.orderNumber,
        status: order.status,
        statusHistory: order.statusHistory,
        courier: order.courier,
        pricing: order.pricing,
        payment: order.payment,
        createdAt: order.createdAt,
      },
    });
  })
);

// --- Customer / Admin Order Cancellation w/ Atomic Stock Restoration (Section 78) ---
ordersRouter.post(
  '/:orderNumber/cancel',
  requireDatabase,
  optionalAuth,
  validateBody(z.object({ reason: z.string().min(3).max(400), mobile: z.string().optional() })),
  asyncHandler(async (req, res) => {
    const order = await Order.findOne({ orderNumber: req.params.orderNumber });
    if (!order) throw new AppError(404, 'NOT_FOUND', 'ORDER_NOT_FOUND');

    const isStaff = Boolean(req.auth && req.auth.role !== 'customer');
    const isOwner = req.auth && String(order.userId) === req.auth.userId;
    const matchesGuestMobile = req.body.mobile && req.body.mobile === order.customer.mobile;

    if (!isStaff && !isOwner && !matchesGuestMobile) {
      throw new AppError(403, 'FORBIDDEN', 'FORBIDDEN');
    }

    if (!isStaff && ['shipped', 'in_transit', 'delivered', 'cancelled'].includes(order.status)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'ORDER_CANNOT_BE_CANCELLED');
    }

    // Restore stock atomically if not already restored
    if (!order.cancellation?.stockRestored) {
      for (const item of order.items) {
        if (item.variationId) {
          await Product.updateOne(
            { _id: item.productId, 'variations._id': item.variationId },
            { $inc: { 'variations.$.stock': item.quantity, 'variations.$.reservedStock': -item.quantity, soldCount: -item.quantity } }
          );
        } else {
          await Product.updateOne(
            { _id: item.productId },
            { $inc: { stock: item.quantity, reservedStock: -item.quantity, soldCount: -item.quantity } }
          );
        }
      }
    }

    order.status = 'cancelled';
    order.statusHistory.push({
      status: 'cancelled',
      note: req.body.reason,
      changedBy: req.auth?.userId as unknown as undefined,
      changedAt: new Date(),
    });
    order.cancellation = {
      cancelledBy: isStaff ? 'admin' : 'customer',
      actorId: req.auth?.userId as unknown as undefined,
      reason: req.body.reason,
      cancelledAt: new Date(),
      stockRestored: true,
    };
    await order.save();

    dispatchEventNotification({
      eventKey: 'order_cancelled',
      userId: order.userId ? String(order.userId) : undefined,
      email: order.customer.email,
      mobile: order.customer.mobile,
      vars: { orderNumber: order.orderNumber },
    }).catch(() => {});

    res.json({ success: true, data: order });
  })
);

// --- Admin Order List, Verification Queue, Call Logging & Status Updates (Sections 26-28) ---
ordersRouter.get(
  '/admin/list',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.ORDERS_READ),
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = buildPagination(req.query.page, req.query.limit);
    const filter: Record<string, unknown> = {};
    if (req.query.status) filter.status = String(req.query.status);
    if (req.query.verificationState) filter['manualVerification.state'] = String(req.query.verificationState);
    if (req.query.riskLevel) filter['riskAssessment.level'] = String(req.query.riskLevel);
    if (req.query.assignedStaffId) filter['manualVerification.assignedStaffId'] = String(req.query.assignedStaffId);
    if (req.query.q) {
      const rx = new RegExp(String(req.query.q), 'i');
      filter.$or = [{ orderNumber: rx }, { 'customer.mobile': rx }, { 'customer.name': rx }];
    }

    const [orders, total] = await Promise.all([
      Order.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      Order.countDocuments(filter),
    ]);
    res.json({ success: true, data: orders, pagination: { page, limit, total } });
  })
);

// Prioritized Call Verification Queue (Section 24 & 27)
ordersRouter.get(
  '/admin/verification-queue',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.ORDERS_VERIFY),
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = buildPagination(req.query.page, req.query.limit);
    const filter: Record<string, unknown> = {
      status: { $in: ['new_order', 'pending_verification'] },
      'manualVerification.state': {
        $in: ['pending_calls', 'customer_not_reachable', 'follow_up_required'],
      },
    };
    if (req.query.preferredWindow) {
      filter['callPreference.preferredWindow'] = String(req.query.preferredWindow);
    }

    const [queue, total] = await Promise.all([
      Order.find(filter)
        .sort({ 'riskAssessment.score': -1, createdAt: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Order.countDocuments(filter),
    ]);

    res.json({ success: true, data: queue, pagination: { page, limit, total } });
  })
);

// Formula-Safe UTF-8 CSV Order Export (Section 80)
ordersRouter.get(
  '/admin/export.csv',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.ORDERS_READ),
  asyncHandler(async (req, res) => {
    const filter: Record<string, unknown> = {};
    if (req.query.status) filter.status = String(req.query.status);
    if (req.query.from || req.query.to) {
      const dateRange: Record<string, Date> = {};
      if (req.query.from) dateRange.$gte = new Date(String(req.query.from));
      if (req.query.to) dateRange.$lte = new Date(String(req.query.to));
      filter.createdAt = dateRange;
    }

    const orders = await Order.find(filter).sort({ createdAt: -1 }).limit(2000).lean();
    const headers = [
      'OrderNumber',
      'CreatedAt',
      'CustomerName',
      'Mobile',
      'Division',
      'District',
      'Upazila',
      'Status',
      'VerificationState',
      'RiskLevel',
      'PaymentMethod',
      'PaymentStatus',
      'Subtotal',
      'Discount',
      'DeliveryCharge',
      'TotalAmount',
      'CourierProvider',
      'TrackingNumber',
    ];
    const rows = orders.map((o) => [
      o.orderNumber,
      o.createdAt.toISOString(),
      o.customer.name,
      o.customer.mobile,
      o.shippingAddress.division,
      o.shippingAddress.district,
      o.shippingAddress.upazila,
      o.status,
      o.manualVerification?.state || '',
      o.riskAssessment?.level || '',
      o.payment.method,
      o.payment.status,
      o.pricing.subtotal,
      (o.pricing.itemDiscount || 0) + (o.pricing.offerDiscount || 0) + (o.pricing.couponDiscount || 0),
      o.pricing.deliveryCharge,
      o.pricing.totalAmount,
      o.courier?.provider || '',
      o.courier?.trackingNumber || '',
    ]);

    const csv = buildCsv(headers, rows);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="tinneys-orders-export.csv"');
    res.send(csv);
  })
);

// Bulk Order Status Update (Section 26)
ordersRouter.post(
  '/admin/bulk-status',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.ORDERS_UPDATE),
  validateBody(
    z.object({
      orderNumbers: z.array(z.string()).min(1).max(100),
      status: z.enum(ORDER_STATUSES),
      note: z.string().max(400).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const orders = await Order.find({ orderNumber: { $in: req.body.orderNumbers } });
    const updatedOrderNumbers: string[] = [];

    for (const order of orders) {
      order.status = req.body.status;
      order.statusHistory.push({
        status: req.body.status,
        note: req.body.note || 'Bulk status update',
        changedBy: req.auth!.userId as unknown as never,
        changedAt: new Date(),
      });
      await order.save();
      updatedOrderNumbers.push(order.orderNumber);
    }

    await recordAuditLog({
      req,
      action: 'orders_bulk_status_updated',
      resource: 'order',
      after: { status: req.body.status, count: updatedOrderNumbers.length, orderNumbers: updatedOrderNumbers },
    });

    res.json({
      success: true,
      data: { updatedCount: updatedOrderNumbers.length, orderNumbers: updatedOrderNumbers },
    });
  })
);

ordersRouter.post(
  '/admin/:orderNumber/verify-call',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.ORDERS_VERIFY),
  validateBody(
    z.object({
      outcome: z.enum(VERIFICATION_STATES),
      note: z.string().max(500).optional(),
      assignStaffId: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const order = await Order.findOne({ orderNumber: req.params.orderNumber });
    if (!order) throw new AppError(404, 'NOT_FOUND', 'ORDER_NOT_FOUND');

    order.manualVerification.callAttempts.push({
      attemptedAt: new Date(),
      staffId: req.auth!.userId as unknown as never,
      outcome: req.body.outcome,
      note: req.body.note,
    });
    order.manualVerification.state = req.body.outcome;
    if (req.body.note) order.manualVerification.staffNotes = req.body.note;
    if (req.body.assignStaffId) {
      order.manualVerification.assignedStaffId = req.body.assignStaffId as unknown as never;
    }

    if (req.body.outcome === 'confirmed') {
      order.manualVerification.verifiedAt = new Date();
      order.manualVerification.verifiedBy = req.auth!.userId as unknown as never;
      order.status = 'confirmed';
      order.statusHistory.push({
        status: 'confirmed',
        note: 'Verified via manual confirmation call',
        changedBy: req.auth!.userId as unknown as never,
        changedAt: new Date(),
      });
      dispatchEventNotification({
        eventKey: 'order_confirmed',
        userId: order.userId ? String(order.userId) : undefined,
        email: order.customer.email,
        mobile: order.customer.mobile,
        vars: { orderNumber: order.orderNumber },
      }).catch(() => {});
    } else if (req.body.outcome === 'rejected') {
      order.status = 'cancelled';
      order.statusHistory.push({
        status: 'cancelled',
        note: req.body.note || 'Rejected during manual call verification',
        changedBy: req.auth!.userId as unknown as never,
        changedAt: new Date(),
      });
    }

    await order.save();
    await recordAuditLog({
      req,
      action: 'order_manual_verification_call',
      resource: 'order',
      resourceId: order.orderNumber,
      after: req.body,
    });

    res.json({ success: true, data: order });
  })
);

ordersRouter.patch(
  '/admin/:orderNumber/status',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.ORDERS_UPDATE),
  validateBody(z.object({ status: z.enum(ORDER_STATUSES), note: z.string().optional() })),
  asyncHandler(async (req, res) => {
    const order = await Order.findOne({ orderNumber: req.params.orderNumber });
    if (!order) throw new AppError(404, 'NOT_FOUND', 'ORDER_NOT_FOUND');

    const prevStatus = order.status;
    order.status = req.body.status;
    order.statusHistory.push({
      status: req.body.status,
      note: req.body.note,
      changedBy: req.auth!.userId as unknown as never,
      changedAt: new Date(),
    });

    // When delivered, award loyalty points, update stats, and issue warranties (Section 107)
    if (req.body.status === 'delivered' && prevStatus !== 'delivered') {
      const productIds = order.items.map((i) => i.productId);
      const warrantyProducts = await Product.find({
        _id: { $in: productIds },
        'warranty.enabled': true,
      })
        .select('warranty sku')
        .lean();
      const warrantyMap = new Map(warrantyProducts.map((p) => [String(p._id), p]));
      const startDate = new Date();
      for (const item of order.items) {
        const wp = warrantyMap.get(String(item.productId));
        if (wp?.warranty?.enabled && wp.warranty.durationMonths > 0) {
          const expiryDate = new Date(startDate);
          expiryDate.setMonth(expiryDate.getMonth() + wp.warranty.durationMonths);
          await WarrantyRecord.create({
            warrantyNumber: `WRN-${generateRandomToken(4).toUpperCase()}`,
            orderId: order._id,
            orderNumber: order.orderNumber,
            productId: item.productId,
            sku: item.sku,
            customerMobile: order.customer.mobile,
            userId: order.userId,
            durationMonths: wp.warranty.durationMonths,
            warrantyType: wp.warranty.type === 'none' ? 'seller' : wp.warranty.type,
            startDate,
            expiryDate,
            status: 'active',
          }).catch(() => {});
        }
      }

      if (order.userId) {
        const points = Math.floor(order.pricing.totalAmount / 100);
        if (points > 0) {
          await User.updateOne(
            { _id: order.userId },
            {
              $inc: {
                loyaltyPoints: points,
                'orderStats.totalOrders': 1,
                'orderStats.deliveredOrders': 1,
                'orderStats.totalSpent': order.pricing.totalAmount,
              },
              $set: { 'orderStats.lastOrderAt': new Date() },
            }
          );
          await LoyaltyLedger.create({
            userId: order.userId,
            orderId: order._id,
            pointsDelta: points,
            type: 'earn',
            description: `Earned from order ${order.orderNumber}`,
          });
        }
      }
      dispatchEventNotification({
        eventKey: 'order_delivered',
        userId: order.userId ? String(order.userId) : undefined,
        email: order.customer.email,
        mobile: order.customer.mobile,
        vars: { orderNumber: order.orderNumber },
      }).catch(() => {});
    } else if (req.body.status === 'shipped') {
      dispatchEventNotification({
        eventKey: 'order_shipped',
        userId: order.userId ? String(order.userId) : undefined,
        email: order.customer.email,
        mobile: order.customer.mobile,
        vars: { orderNumber: order.orderNumber },
      }).catch(() => {});
    }

    await order.save();
    await recordAuditLog({
      req,
      action: 'order_status_updated',
      resource: 'order',
      resourceId: order.orderNumber,
      before: { status: prevStatus },
      after: { status: order.status },
    });

    res.json({ success: true, data: order });
  })
);

// --- Branded Invoice PDF / JSON (Sections 59-61) ---
ordersRouter.get(
  '/:orderNumber/invoice',
  requireDatabase,
  requireAuth,
  asyncHandler(async (req, res) => {
    const order = await Order.findOne({ orderNumber: req.params.orderNumber });
    if (!order) throw new AppError(404, 'NOT_FOUND', 'ORDER_NOT_FOUND');

    const isStaff = req.auth!.role !== 'customer';
    if (!isStaff && String(order.userId) !== req.auth!.userId) {
      throw new AppError(403, 'FORBIDDEN', 'FORBIDDEN');
    }

    const invoiceType = (String(req.query.type || 'customer') as InvoiceType);
    if (!isStaff && invoiceType !== 'customer' && invoiceType !== 'order_summary') {
      throw new AppError(403, 'FORBIDDEN', 'FORBIDDEN');
    }

    const siteConfig = await SiteConfig.findOne({ key: 'default' });
    if (req.query.format === 'json') {
      return res.json({ success: true, invoiceType, data: order });
    }

    const pdfBuffer = await generateOrderInvoicePdf(order, invoiceType, siteConfig);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${order.invoiceNumber}-${invoiceType}.pdf"`);
    res.send(pdfBuffer);
  })
);

// --- Return, Refund & Exchange Requests (Section 77) ---
ordersRouter.post(
  '/returns',
  requireDatabase,
  optionalAuth,
  validateBody(
    z.object({
      orderNumber: z.string(),
      customerMobile: z.string(),
      type: z.enum(['return', 'refund', 'exchange']),
      reason: z.string().min(5),
      productCondition: z.enum(['unopened', 'used', 'damaged', 'defective', 'wrong_item']),
      items: z.array(
        z.object({
          productId: z.string(),
          sku: z.string().optional(),
          quantity: z.number().int().min(1),
          exchangeVariationId: z.string().optional(),
        })
      ),
      evidenceImages: z.array(z.string().url()).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const order = await Order.findOne({ orderNumber: req.body.orderNumber });
    if (!order) throw new AppError(404, 'NOT_FOUND', 'ORDER_NOT_FOUND');
    if (order.customer.mobile !== req.body.customerMobile && req.auth?.role === 'customer') {
      throw new AppError(403, 'FORBIDDEN', 'MOBILE_MISMATCH');
    }

    const request = await ReturnRequest.create({
      requestNumber: `RET-${generateRandomToken(3).toUpperCase()}`,
      orderId: order._id,
      orderNumber: order.orderNumber,
      userId: req.auth?.userId || order.userId,
      customerMobile: req.body.customerMobile,
      type: req.body.type,
      reason: req.body.reason,
      productCondition: req.body.productCondition,
      items: req.body.items,
      evidenceImages: req.body.evidenceImages || [],
    });

    res.status(201).json({ success: true, data: request });
  })
);

ordersRouter.get(
  '/admin/returns',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.RETURNS_MANAGE),
  asyncHandler(async (_req, res) => {
    const returns = await ReturnRequest.find().sort({ createdAt: -1 }).limit(100).lean();
    res.json({ success: true, data: returns });
  })
);

ordersRouter.patch(
  '/admin/returns/:id',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.RETURNS_MANAGE),
  validateBody(
    z.object({
      status: z.enum(['requested', 'under_review', 'approved', 'rejected', 'pickup_scheduled', 'received', 'refunded', 'exchanged']),
      refundAmount: z.number().min(0).optional(),
      refundMethod: z.string().optional(),
      refundStatus: z.enum(['none', 'pending', 'processed', 'failed']).optional(),
      returnTrackingNumber: z.string().optional(),
      staffNote: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const updated = await ReturnRequest.findByIdAndUpdate(
      req.params.id,
      { $set: { ...req.body, reviewedBy: req.auth!.userId } },
      { new: true }
    );
    if (!updated) throw new AppError(404, 'NOT_FOUND', 'RETURN_REQUEST_NOT_FOUND');

    if (req.body.status === 'refunded') {
      await Order.updateOne({ _id: updated.orderId }, { $set: { status: 'refunded', 'payment.status': 'refunded' } });
    }
    res.json({ success: true, data: updated });
  })
);

// --- Custom Order Workflow Status Labels (Section 121) ---
ordersRouter.get(
  '/admin/custom-statuses',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.ORDERS_READ),
  asyncHandler(async (_req, res) => {
    const cfg = await SiteConfig.findOne({ key: 'default' }).select('businessRules.customOrderStatuses').lean();
    res.json({ success: true, data: cfg?.businessRules?.customOrderStatuses || [] });
  })
);

ordersRouter.put(
  '/admin/custom-statuses',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SYSTEM_CONFIG),
  validateBody(
    z.object({
      customOrderStatuses: z.array(
        z.object({
          key: z.string().min(2).max(40),
          label: z.object({ bn: z.string(), en: z.string() }),
          color: z.string().optional(),
          isFinal: z.boolean().optional(),
        })
      ),
    })
  ),
  asyncHandler(async (req, res) => {
    const cfg = await SiteConfig.findOneAndUpdate(
      { key: 'default' },
      { $set: { 'businessRules.customOrderStatuses': req.body.customOrderStatuses } },
      { new: true, upsert: true }
    );
    res.json({ success: true, data: cfg.businessRules.customOrderStatuses });
  })
);

// --- Order Priority, Staff Assignment & Internal Notes (Sections 122, 123, 154) ---
ordersRouter.patch(
  '/admin/:orderNumber/priority',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.ORDERS_UPDATE),
  validateBody(
    z.object({
      priority: z.enum(['normal', 'high', 'urgent', 'special']).optional(),
      assignedStaffId: z.string().optional(),
      customStatusLabel: z.string().max(60).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const updated = await Order.findOneAndUpdate(
      { orderNumber: req.params.orderNumber },
      { $set: req.body },
      { new: true }
    );
    if (!updated) throw new AppError(404, 'NOT_FOUND', 'ORDER_NOT_FOUND');
    res.json({ success: true, data: updated });
  })
);

ordersRouter.post(
  '/admin/:orderNumber/internal-notes',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.ORDERS_READ),
  validateBody(z.object({ note: z.string().min(1).max(1000) })),
  asyncHandler(async (req, res) => {
    const order = await Order.findOne({ orderNumber: req.params.orderNumber });
    if (!order) throw new AppError(404, 'NOT_FOUND', 'ORDER_NOT_FOUND');
    order.internalStaffNotes.push({
      staffId: req.auth!.userId as unknown as never,
      staffName: req.auth!.name || req.auth!.email,
      note: req.body.note,
      createdAt: new Date(),
    });
    await order.save();
    res.status(201).json({ success: true, data: order.internalStaffNotes });
  })
);

// --- Partial Order Cancellation with Atomic Stock Restock (Section 125) ---
ordersRouter.post(
  '/admin/:orderNumber/partial-cancel',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.ORDERS_UPDATE),
  validateBody(
    z.object({
      reason: z.string().min(3).max(400),
      items: z
        .array(
          z.object({
            productId: z.string(),
            variationId: z.string().optional(),
            quantity: z.number().int().min(1),
          })
        )
        .min(1),
    })
  ),
  asyncHandler(async (req, res) => {
    const order = await Order.findOne({ orderNumber: req.params.orderNumber });
    if (!order) throw new AppError(404, 'NOT_FOUND', 'ORDER_NOT_FOUND');
    if (['delivered', 'cancelled', 'refunded'].includes(order.status)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'ORDER_CANNOT_BE_PARTIALLY_CANCELLED');
    }

    let cancelledAmount = 0;
    for (const cancelReq of req.body.items) {
      const line = order.items.find(
        (i) =>
          String(i.productId) === cancelReq.productId &&
          String(i.variationId || '') === String(cancelReq.variationId || '')
      );
      if (!line) throw new AppError(404, 'NOT_FOUND', 'ORDER_ITEM_NOT_FOUND');
      const activeQty = line.quantity - (line.cancelledQty || 0);
      if (cancelReq.quantity > activeQty) {
        throw new AppError(400, 'VALIDATION_ERROR', 'CANCEL_QTY_EXCEEDS_ACTIVE');
      }

      const effectiveUnit = line.discountPrice !== undefined && line.discountPrice < line.unitPrice ? line.discountPrice : line.unitPrice;
      cancelledAmount += effectiveUnit * cancelReq.quantity;
      line.cancelledQty = (line.cancelledQty || 0) + cancelReq.quantity;
      line.quantity -= cancelReq.quantity;
      line.lineTotal = Math.max(0, Math.round(effectiveUnit * line.quantity * 100) / 100);

      if (line.variationId) {
        await Product.updateOne(
          { _id: line.productId, 'variations._id': line.variationId },
          {
            $inc: {
              'variations.$.stock': cancelReq.quantity,
              'variations.$.reservedStock': -cancelReq.quantity,
              soldCount: -cancelReq.quantity,
            },
          }
        );
      } else {
        const prod = await Product.findByIdAndUpdate(
          line.productId,
          { $inc: { stock: cancelReq.quantity, reservedStock: -cancelReq.quantity, soldCount: -cancelReq.quantity } },
          { new: true }
        );
        if (prod) {
          await StockMovement.create({
            productId: prod._id,
            sku: line.sku,
            type: 'partial_cancel_restock',
            quantityDelta: cancelReq.quantity,
            previousStock: prod.stock - cancelReq.quantity,
            newStock: prod.stock,
            referenceType: 'order_partial_cancel',
            referenceId: order.orderNumber,
            note: req.body.reason,
            actorId: req.auth!.userId as unknown as never,
          });
        }
      }
    }

    order.pricing.subtotal = Math.max(0, order.pricing.subtotal - cancelledAmount);
    order.pricing.totalAmount = Math.max(0, order.pricing.totalAmount - cancelledAmount);
    order.modificationHistory.push({
      modifiedBy: req.auth!.userId as unknown as never,
      reason: `Partial cancel: ${req.body.reason}`,
      changes: { cancelledItems: req.body.items, cancelledAmount },
      modifiedAt: new Date(),
    });
    await order.save();

    await recordAuditLog({
      req,
      action: 'order_partially_cancelled',
      resource: 'order',
      resourceId: order.orderNumber,
      after: { cancelledAmount, items: req.body.items },
    });

    res.json({ success: true, data: order });
  })
);

// --- Pre-processing Order Modification (Section 126) ---
ordersRouter.patch(
  '/admin/:orderNumber/modify',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.ORDERS_UPDATE),
  validateBody(
    z.object({
      reason: z.string().min(3).max(300),
      shippingAddress: z
        .object({
          division: z.string().optional(),
          district: z.string().optional(),
          upazila: z.string().optional(),
          fullAddress: z.string().optional(),
          additionalInstructions: z.string().optional(),
        })
        .optional(),
      callPreference: z
        .object({
          preferredWindow: z
            .enum(['morning', 'noon', 'afternoon', 'evening', 'night', 'specific_time', 'custom'])
            .optional(),
          specificTime: z.string().optional(),
          customNote: z.string().optional(),
        })
        .optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const order = await Order.findOne({ orderNumber: req.params.orderNumber });
    if (!order) throw new AppError(404, 'NOT_FOUND', 'ORDER_NOT_FOUND');
    if (['shipped', 'in_transit', 'delivered', 'cancelled'].includes(order.status)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'ORDER_LOCKED_AFTER_SHIPPING');
    }

    if (req.body.shippingAddress) {
      Object.assign(order.shippingAddress, req.body.shippingAddress);
    }
    if (req.body.callPreference) {
      Object.assign(order.callPreference, req.body.callPreference);
    }
    order.modificationHistory.push({
      modifiedBy: req.auth!.userId as unknown as never,
      reason: req.body.reason,
      changes: req.body,
      modifiedAt: new Date(),
    });
    await order.save();

    res.json({ success: true, data: order });
  })
);

// --- Split Shipments Across Warehouses / Couriers (Section 127) ---
ordersRouter.post(
  '/admin/:orderNumber/split-shipments',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.COURIER_DISPATCH),
  validateBody(
    z.object({
      splits: z
        .array(
          z.object({
            warehouseId: z.string().optional(),
            provider: z.string().default('steadfast'),
            trackingNumber: z.string().optional(),
            consignmentId: z.string().optional(),
            items: z.array(
              z.object({
                productId: z.string(),
                sku: z.string(),
                quantity: z.number().int().min(1),
              })
            ),
          })
        )
        .min(1),
    })
  ),
  asyncHandler(async (req, res) => {
    const order = await Order.findOne({ orderNumber: req.params.orderNumber });
    if (!order) throw new AppError(404, 'NOT_FOUND', 'ORDER_NOT_FOUND');

    for (let idx = 0; idx < req.body.splits.length; idx++) {
      const split = req.body.splits[idx];
      const tracking = split.trackingNumber || `SPL-${order.orderNumber}-${idx + 1}`;
      const consignment = split.consignmentId || `CNS-${generateRandomToken(3).toUpperCase()}`;

      const shipment = await CourierShipment.create({
        orderId: order._id,
        orderNumber: order.orderNumber,
        provider: split.provider,
        idempotencyKey: `split:${order.orderNumber}:${idx + 1}:${generateRandomToken(2)}`,
        consignmentId: consignment,
        trackingNumber: tracking,
        codAmount: idx === 0 && order.payment.method === 'cod' ? order.pricing.totalAmount : 0,
        deliveryFee: 0,
        bookingStatus: 'booked',
        trackingHistory: [{ status: 'booked', message: `Split shipment #${idx + 1}`, timestamp: new Date() }],
      });

      order.splitShipments.push({
        shipmentId: shipment._id as unknown as never,
        warehouseId: split.warehouseId as unknown as never,
        provider: split.provider,
        trackingNumber: tracking,
        consignmentId: consignment,
        items: split.items,
        status: 'booked',
        createdAt: new Date(),
      });
    }

    order.status = 'courier_assigned';
    order.statusHistory.push({
      status: 'courier_assigned',
      note: `Created ${req.body.splits.length} split shipments`,
      changedBy: req.auth!.userId as unknown as never,
      changedAt: new Date(),
    });
    await order.save();

    res.status(201).json({ success: true, data: order.splitShipments });
  })
);
