export interface OrderRiskSignals {
  duplicateOrderInWindow: boolean;
  recentOrdersSameMobile24h: number;
  recentOrdersSameIp1h: number;
  previousFailedDeliveries: number;
  previousSuccessfulDeliveries: number;
  orderTotalBdt: number;
  isGuestCheckout: boolean;
  addressIncompleteOrSuspicious: boolean;
  highValueCodThresholdBdt?: number;
}

export interface RiskAssessmentResult {
  score: number;
  level: 'low' | 'medium' | 'high';
  requiresManualReview: boolean;
  reasons: string[];
}

export function assessOrderRisk(signals: OrderRiskSignals): RiskAssessmentResult {
  let score = 0;
  const reasons: string[] = [];

  if (signals.duplicateOrderInWindow) {
    score += 35;
    reasons.push('duplicate_order_short_window');
  }

  if (signals.recentOrdersSameMobile24h >= 3) {
    score += 25;
    reasons.push('high_mobile_order_frequency');
  } else if (signals.recentOrdersSameMobile24h === 2) {
    score += 10;
    reasons.push('repeat_mobile_order_24h');
  }

  if (signals.recentOrdersSameIp1h >= 4) {
    score += 25;
    reasons.push('abnormal_ip_device_frequency');
  } else if (signals.recentOrdersSameIp1h >= 2) {
    score += 10;
    reasons.push('multiple_ip_orders_1h');
  }

  if (signals.previousFailedDeliveries >= 2) {
    score += 30;
    reasons.push('multiple_previous_failed_deliveries');
  } else if (signals.previousFailedDeliveries === 1) {
    score += 12;
    reasons.push('previous_failed_delivery');
  }

  if (signals.addressIncompleteOrSuspicious) {
    score += 15;
    reasons.push('suspicious_or_incomplete_address');
  }

  const threshold = signals.highValueCodThresholdBdt ?? 15000;
  if (signals.isGuestCheckout && signals.orderTotalBdt >= threshold) {
    score += 15;
    reasons.push('high_value_guest_cod_order');
  }

  if (signals.previousSuccessfulDeliveries >= 3 && signals.previousFailedDeliveries === 0) {
    score = Math.max(0, score - 15);
  }

  const clampedScore = Math.min(100, Math.max(0, score));
  const level: 'low' | 'medium' | 'high' =
    clampedScore >= 60 ? 'high' : clampedScore >= 30 ? 'medium' : 'low';

  return {
    score: clampedScore,
    level,
    requiresManualReview: clampedScore >= 30,
    reasons,
  };
}
