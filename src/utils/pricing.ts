export type OfferType =
  | 'percentage'
  | 'fixed'
  | 'bogo'
  | 'buy_x_get_y'
  | 'buy_more_save_more'
  | 'bundle'
  | 'combo'
  | 'category'
  | 'brand'
  | 'product'
  | 'min_order'
  | 'first_order'
  | 'returning_customer'
  | 'limited_time'
  | 'flash_sale'
  | 'free_delivery';

export interface PricedCartItem {
  productId: string;
  categoryId?: string;
  brandId?: string;
  quantity: number;
  unitPrice: number;
  discountPrice?: number;
  taxPercent?: number;
  freeDelivery?: boolean;
  isCombo?: boolean;
}

export interface ApplicableOffer {
  id: string;
  name: string;
  type: OfferType;
  priority: number;
  stackable?: boolean;
  discountMode?: 'percentage' | 'fixed';
  discountValue: number;
  buyQty?: number;
  getQty?: number;
  tiers?: Array<{ minQty: number; discountPercent: number }>;
  minPurchase?: number;
  maxDiscount?: number;
  productIds?: string[];
  categoryIds?: string[];
  brandIds?: string[];
  requiresCoupon?: boolean;
  isFirstOrder?: boolean;
  isReturningCustomer?: boolean;
}

export interface ApplicableCoupon {
  code: string;
  type: 'percentage' | 'fixed' | 'free_shipping' | 'first_order' | 'category' | 'product';
  discountValue: number;
  minPurchase?: number;
  maxDiscount?: number;
  categoryIds?: string[];
  productIds?: string[];
}

export interface DeliveryRuleInput {
  baseCharge: number;
  freeDeliveryMinimum?: number;
  isFreeDeliveryArea?: boolean;
  isCampaignFreeDelivery?: boolean;
  isCustomerGroupFreeDelivery?: boolean;
  weightKg?: number;
  extraWeightChargePerKg?: number;
}

export interface PricingCalculationInput {
  items: PricedCartItem[];
  offers?: ApplicableOffer[];
  coupon?: ApplicableCoupon | null;
  delivery: DeliveryRuleInput;
  defaultVatPercent?: number;
  isFirstOrder?: boolean;
  isReturningCustomer?: boolean;
  loyaltyPointsToRedeem?: number;
  loyaltyPointValueBdt?: number;
  giftCardAvailableBalance?: number;
}

export interface PricingBreakdown {
  subtotal: number;
  itemDiscount: number;
  offerDiscount: number;
  appliedOffers: Array<{ id: string; name: string; amount: number }>;
  couponDiscount: number;
  taxAmount: number;
  deliveryCharge: number;
  freeDeliveryApplied: boolean;
  freeDeliveryReason?: string;
  loyaltyPointsUsed: number;
  loyaltyDiscount: number;
  giftCardDiscount: number;
  totalAmount: number;
}

const roundMoney = (val: number): number => Math.max(0, Math.round(val * 100) / 100);

export function calculatePricingBreakdown(input: PricingCalculationInput): PricingBreakdown {
  let subtotal = 0;
  let itemDiscount = 0;
  let taxAmount = 0;
  let allItemsFreeDelivery = input.items.length > 0;

  for (const item of input.items) {
    const qty = Math.max(0, item.quantity);
    const regularTotal = item.unitPrice * qty;
    const effectiveUnit =
      item.discountPrice !== undefined && item.discountPrice >= 0 && item.discountPrice < item.unitPrice
        ? item.discountPrice
        : item.unitPrice;
    const effectiveTotal = effectiveUnit * qty;

    subtotal += regularTotal;
    itemDiscount += regularTotal - effectiveTotal;

    const itemVat = item.taxPercent ?? input.defaultVatPercent ?? 0;
    if (itemVat > 0) {
      taxAmount += (effectiveTotal * itemVat) / 100;
    }
    if (!item.freeDelivery) {
      allItemsFreeDelivery = false;
    }
  }

  let workingAmount = Math.max(0, subtotal - itemDiscount);
  let offerDiscount = 0;
  let offerGrantsFreeDelivery = false;
  const appliedOffers: Array<{ id: string; name: string; amount: number }> = [];

  const sortedOffers = [...(input.offers || [])].sort((a, b) => a.priority - b.priority);

  for (const offer of sortedOffers) {
    if (offer.requiresCoupon && !input.coupon) continue;
    if (offer.minPurchase && workingAmount < offer.minPurchase) continue;
    if (offer.type === 'first_order' && !input.isFirstOrder) continue;
    if (offer.type === 'returning_customer' && !input.isReturningCustomer) continue;

    // Determine eligible items
    const matchingItems = input.items.filter((item) => {
      if (offer.productIds?.length && !offer.productIds.includes(item.productId)) return false;
      if (offer.categoryIds?.length && (!item.categoryId || !offer.categoryIds.includes(item.categoryId))) {
        return false;
      }
      if (offer.brandIds?.length && (!item.brandId || !offer.brandIds.includes(item.brandId))) {
        return false;
      }
      return true;
    });

    if (matchingItems.length === 0) continue;

    if (offer.type === 'free_delivery') {
      offerGrantsFreeDelivery = true;
      appliedOffers.push({ id: offer.id, name: offer.name, amount: 0 });
      if (!offer.stackable) break;
      continue;
    }

    const eligibleSubtotal = matchingItems.reduce((sum, item) => {
      const unit =
        item.discountPrice !== undefined && item.discountPrice < item.unitPrice
          ? item.discountPrice
          : item.unitPrice;
      return sum + unit * item.quantity;
    }, 0);

    let computed = 0;

    if (offer.type === 'bogo') {
      for (const item of matchingItems) {
        const freeUnits = Math.floor(item.quantity / 2);
        const unit =
          item.discountPrice !== undefined && item.discountPrice < item.unitPrice
            ? item.discountPrice
            : item.unitPrice;
        computed += freeUnits * unit;
      }
    } else if (offer.type === 'buy_x_get_y') {
      const buyQty = Math.max(1, offer.buyQty || 2);
      const getQty = Math.max(1, offer.getQty || 1);
      const cycle = buyQty + getQty;
      for (const item of matchingItems) {
        const freeUnits = Math.floor(item.quantity / cycle) * getQty;
        const unit =
          item.discountPrice !== undefined && item.discountPrice < item.unitPrice
            ? item.discountPrice
            : item.unitPrice;
        computed += freeUnits * unit;
      }
    } else if (offer.type === 'buy_more_save_more' && offer.tiers?.length) {
      const totalQty = matchingItems.reduce((sum, i) => sum + i.quantity, 0);
      const matchedTier = [...offer.tiers]
        .sort((a, b) => b.minQty - a.minQty)
        .find((tier) => totalQty >= tier.minQty);
      if (matchedTier) {
        computed = (eligibleSubtotal * matchedTier.discountPercent) / 100;
      }
    } else if (
      offer.type === 'fixed' ||
      offer.discountMode === 'fixed'
    ) {
      computed = offer.discountValue;
    } else {
      computed = (eligibleSubtotal * offer.discountValue) / 100;
    }

    if (offer.maxDiscount && computed > offer.maxDiscount) {
      computed = offer.maxDiscount;
    }
    computed = Math.min(computed, workingAmount);
    computed = roundMoney(computed);

    if (computed > 0) {
      offerDiscount += computed;
      workingAmount = Math.max(0, workingAmount - computed);
      appliedOffers.push({ id: offer.id, name: offer.name, amount: computed });
      if (!offer.stackable) break;
    }
  }

  // Coupon calculation
  let couponDiscount = 0;
  let couponFreeShipping = false;
  const coupon = input.coupon;

  if (coupon) {
    const meetsMin = !coupon.minPurchase || workingAmount >= coupon.minPurchase;
    const meetsFirstOrder = coupon.type !== 'first_order' || Boolean(input.isFirstOrder);

    if (meetsMin && meetsFirstOrder) {
      if (coupon.type === 'free_shipping') {
        couponFreeShipping = true;
      } else {
        let couponBase = workingAmount;
        if (coupon.type === 'category' && coupon.categoryIds?.length) {
          couponBase = input.items
            .filter((i) => i.categoryId && coupon.categoryIds!.includes(i.categoryId))
            .reduce((s, i) => s + (i.discountPrice ?? i.unitPrice) * i.quantity, 0);
        } else if (coupon.type === 'product' && coupon.productIds?.length) {
          couponBase = input.items
            .filter((i) => coupon.productIds!.includes(i.productId))
            .reduce((s, i) => s + (i.discountPrice ?? i.unitPrice) * i.quantity, 0);
        }
        couponBase = Math.min(couponBase, workingAmount);

        if (coupon.type === 'fixed') {
          couponDiscount = Math.min(coupon.discountValue, couponBase);
        } else {
          couponDiscount = (couponBase * coupon.discountValue) / 100;
        }
        if (coupon.maxDiscount && couponDiscount > coupon.maxDiscount) {
          couponDiscount = coupon.maxDiscount;
        }
        couponDiscount = roundMoney(Math.min(couponDiscount, workingAmount));
        workingAmount = Math.max(0, workingAmount - couponDiscount);
      }
    }
  }

  // Delivery charge & Free delivery rules
  let deliveryCharge = Math.max(0, input.delivery.baseCharge);
  if (input.delivery.weightKg && input.delivery.weightKg > 1 && input.delivery.extraWeightChargePerKg) {
    const extraKg = Math.ceil(input.delivery.weightKg - 1);
    deliveryCharge += extraKg * input.delivery.extraWeightChargePerKg;
  }

  let freeDeliveryApplied = false;
  let freeDeliveryReason: string | undefined;

  if (couponFreeShipping) {
    freeDeliveryApplied = true;
    freeDeliveryReason = 'coupon';
  } else if (allItemsFreeDelivery) {
    freeDeliveryApplied = true;
    freeDeliveryReason = 'product';
  } else if (offerGrantsFreeDelivery) {
    freeDeliveryApplied = true;
    freeDeliveryReason = 'offer';
  } else if (input.delivery.isCampaignFreeDelivery) {
    freeDeliveryApplied = true;
    freeDeliveryReason = 'campaign';
  } else if (input.delivery.isFreeDeliveryArea) {
    freeDeliveryApplied = true;
    freeDeliveryReason = 'area';
  } else if (input.delivery.isCustomerGroupFreeDelivery) {
    freeDeliveryApplied = true;
    freeDeliveryReason = 'customer_group';
  } else if (
    input.delivery.freeDeliveryMinimum !== undefined &&
    input.delivery.freeDeliveryMinimum > 0 &&
    workingAmount >= input.delivery.freeDeliveryMinimum
  ) {
    freeDeliveryApplied = true;
    freeDeliveryReason = 'minimum_order';
  }

  if (freeDeliveryApplied) {
    deliveryCharge = 0;
  }

  const preCreditTotal = roundMoney(workingAmount + taxAmount + deliveryCharge);

  // Loyalty points redemption (capped at pre-credit payable total)
  const pointValue = Math.max(0.01, input.loyaltyPointValueBdt ?? 1);
  const requestedPoints = Math.max(0, Math.floor(input.loyaltyPointsToRedeem ?? 0));
  let loyaltyDiscount = roundMoney(Math.min(requestedPoints * pointValue, preCreditTotal));
  const loyaltyPointsUsed = pointValue > 0 ? Math.min(requestedPoints, Math.floor(loyaltyDiscount / pointValue)) : 0;
  loyaltyDiscount = roundMoney(Math.min(loyaltyPointsUsed * pointValue, preCreditTotal));

  const afterLoyaltyTotal = roundMoney(preCreditTotal - loyaltyDiscount);

  // Gift card balance redemption (capped at remaining payable total)
  const gcBalance = Math.max(0, input.giftCardAvailableBalance ?? 0);
  const giftCardDiscount = roundMoney(Math.min(gcBalance, afterLoyaltyTotal));

  const totalAmount = roundMoney(afterLoyaltyTotal - giftCardDiscount);

  return {
    subtotal: roundMoney(subtotal),
    itemDiscount: roundMoney(itemDiscount),
    offerDiscount: roundMoney(offerDiscount),
    appliedOffers,
    couponDiscount: roundMoney(couponDiscount),
    taxAmount: roundMoney(taxAmount),
    deliveryCharge: roundMoney(deliveryCharge),
    freeDeliveryApplied,
    freeDeliveryReason,
    loyaltyPointsUsed,
    loyaltyDiscount,
    giftCardDiscount,
    totalAmount,
  };
}
