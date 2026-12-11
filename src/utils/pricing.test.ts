import test from 'node:test';
import assert from 'node:assert/strict';
import { calculatePricingBreakdown } from './pricing';

test('calculates percentage offer, coupon, VAT, and free delivery threshold accurately', () => {
  const result = calculatePricingBreakdown({
    items: [
      { productId: 'p1', categoryId: 'c1', quantity: 2, unitPrice: 1000, discountPrice: 900 },
    ],
    offers: [
      {
        id: 'off1',
        name: 'Eid 10%',
        type: 'percentage',
        priority: 1,
        stackable: true,
        discountValue: 10,
      },
    ],
    coupon: {
      code: 'SAVE100',
      type: 'fixed',
      discountValue: 100,
      minPurchase: 1000,
    },
    delivery: {
      baseCharge: 120,
      freeDeliveryMinimum: 1500,
    },
    defaultVatPercent: 5,
  });

  // subtotal = 2000, itemDiscount = 200 -> working = 1800
  // Eid 10% of 1800 = 180 -> working = 1620
  // Coupon SAVE100 = 100 -> working = 1520 (>= 1500 so free delivery applies!)
  // VAT = 5% of 1800 = 90
  // Total = 1520 + 90 + 0 = 1610
  assert.equal(result.subtotal, 2000);
  assert.equal(result.itemDiscount, 200);
  assert.equal(result.offerDiscount, 180);
  assert.equal(result.couponDiscount, 100);
  assert.equal(result.freeDeliveryApplied, true);
  assert.equal(result.deliveryCharge, 0);
  assert.equal(result.taxAmount, 90);
  assert.equal(result.totalAmount, 1610);
});

test('supports BOGO and Buy More Save More offers respecting priority', () => {
  const bogo = calculatePricingBreakdown({
    items: [{ productId: 'p1', quantity: 4, unitPrice: 500 }],
    offers: [
      { id: 'bogo', name: 'BOGO', type: 'bogo', priority: 1, discountValue: 0 },
      { id: 'pct', name: '20% Off', type: 'percentage', priority: 2, discountValue: 20 },
    ],
    delivery: { baseCharge: 60 },
  });

  // Non-stackable priority 1 BOGO gives 2 free items = 1000 off, stops before 20% off
  assert.equal(bogo.offerDiscount, 1000);
  assert.equal(bogo.appliedOffers.length, 1);
  assert.equal(bogo.totalAmount, 1060);
});

test('supports free shipping coupon and weight-based delivery charge', () => {
  const paidShipping = calculatePricingBreakdown({
    items: [{ productId: 'p1', quantity: 1, unitPrice: 400 }],
    delivery: { baseCharge: 60, weightKg: 3, extraWeightChargePerKg: 20 },
  });
  assert.equal(paidShipping.deliveryCharge, 100);
  assert.equal(paidShipping.totalAmount, 500);

  const freeShipping = calculatePricingBreakdown({
    items: [{ productId: 'p1', quantity: 1, unitPrice: 400 }],
    coupon: { code: 'FREESHIP', type: 'free_shipping', discountValue: 0 },
    delivery: { baseCharge: 60, weightKg: 3, extraWeightChargePerKg: 20 },
  });
  assert.equal(freeShipping.freeDeliveryApplied, true);
  assert.equal(freeShipping.freeDeliveryReason, 'coupon');
  assert.equal(freeShipping.deliveryCharge, 0);
  assert.equal(freeShipping.totalAmount, 400);
});

test('caps loyalty points and gift card redemption cleanly without negative totals', () => {
  const result = calculatePricingBreakdown({
    items: [{ productId: 'p1', quantity: 1, unitPrice: 500 }],
    delivery: { baseCharge: 60 },
    loyaltyPointsToRedeem: 200,
    loyaltyPointValueBdt: 1,
    giftCardAvailableBalance: 1000,
  });

  // Pre-credit total = 560 -> 200 loyalty discount -> 360 remaining -> 360 gift card discount -> 0 total
  assert.equal(result.loyaltyPointsUsed, 200);
  assert.equal(result.loyaltyDiscount, 200);
  assert.equal(result.giftCardDiscount, 360);
  assert.equal(result.totalAmount, 0);
});
