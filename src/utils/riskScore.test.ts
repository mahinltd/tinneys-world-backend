import test from 'node:test';
import assert from 'node:assert/strict';
import { assessOrderRisk } from './riskScore';

test('assigns low risk to trusted returning customer with clean history', () => {
  const result = assessOrderRisk({
    duplicateOrderInWindow: false,
    recentOrdersSameMobile24h: 1,
    recentOrdersSameIp1h: 1,
    previousFailedDeliveries: 0,
    previousSuccessfulDeliveries: 5,
    orderTotalBdt: 2500,
    isGuestCheckout: false,
    addressIncompleteOrSuspicious: false,
  });
  assert.equal(result.level, 'low');
  assert.equal(result.requiresManualReview, false);
  assert.equal(result.score, 0);
});

test('flags duplicate + failed delivery history for manual review without blocking', () => {
  const result = assessOrderRisk({
    duplicateOrderInWindow: true,
    recentOrdersSameMobile24h: 3,
    recentOrdersSameIp1h: 2,
    previousFailedDeliveries: 2,
    previousSuccessfulDeliveries: 0,
    orderTotalBdt: 18000,
    isGuestCheckout: true,
    addressIncompleteOrSuspicious: true,
  });
  assert.equal(result.level, 'high');
  assert.equal(result.requiresManualReview, true);
  assert.equal(result.score, 100);
  assert.ok(result.reasons.includes('duplicate_order_short_window'));
  assert.ok(result.reasons.includes('multiple_previous_failed_deliveries'));
});
