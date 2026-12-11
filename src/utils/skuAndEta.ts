import crypto from 'node:crypto';

export function generateAutoSku(params: {
  prefix?: string;
  categoryCode?: string;
  title?: string;
}): string {
  const prefix = (params.prefix || 'TW').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 4) || 'TW';
  const cat = (params.categoryCode || 'GEN').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 4) || 'GEN';
  const slugPart = (params.title || 'ITEM')
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
    .slice(0, 4) || 'ITEM';
  const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `${prefix}-${cat}-${slugPart}-${rand}`;
}

export function computeEan13CheckDigit(twelveDigits: string): number {
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const digit = Number.parseInt(twelveDigits[i] || '0', 10);
    sum += i % 2 === 0 ? digit : digit * 3;
  }
  const mod = sum % 10;
  return mod === 0 ? 0 : 10 - mod;
}

export function generateEan13Barcode(seedDigits?: string): string {
  // Country/vendor prefix 894 (custom store range) + 9 digits + check digit
  const rawSeed = (seedDigits || '').replace(/\D/g, '');
  const randomDigits = String(crypto.randomInt(100_000_000, 999_999_999));
  const body = (`894${rawSeed}${randomDigits}`).slice(0, 12).padEnd(12, '0');
  const check = computeEan13CheckDigit(body);
  return `${body}${check}`;
}

export function isValidEan13(barcode: string): boolean {
  if (!/^\d{13}$/.test(barcode)) return false;
  const expected = computeEan13CheckDigit(barcode.slice(0, 12));
  return Number.parseInt(barcode[12], 10) === expected;
}

export interface DeliveryEtaResult {
  zone: 'inside_dhaka' | 'dhaka_suburbs' | 'outside_dhaka';
  minDays: number;
  maxDays: number;
  estimatedStartDate: string;
  estimatedEndDate: string;
  labelBn: string;
  labelEn: string;
}

export function estimateDeliveryWindow(params: {
  division: string;
  district?: string;
  courierProvider?: string;
  baseDate?: Date;
}): DeliveryEtaResult {
  const div = params.division.trim().toLowerCase();
  const dist = (params.district || '').trim().toLowerCase();
  const provider = (params.courierProvider || '').trim().toLowerCase();

  let zone: DeliveryEtaResult['zone'] = 'outside_dhaka';
  let minDays = 3;
  let maxDays = 5;

  if (div === 'dhaka' && (!dist || dist === 'dhaka')) {
    zone = 'inside_dhaka';
    minDays = 1;
    maxDays = 2;
  } else if (
    div === 'dhaka' &&
    ['gazipur', 'narayanganj', 'savar', 'keraniganj', 'narsingdi', 'manikganj', 'munshiganj'].includes(dist)
  ) {
    zone = 'dhaka_suburbs';
    minDays = 2;
    maxDays = 3;
  }

  // Express couriers shave up to 1 day on outside Dhaka when applicable
  if (provider === 'ecourier' || provider === 'pathao') {
    if (zone === 'outside_dhaka') {
      minDays = 2;
      maxDays = 4;
    }
  }

  const base = params.baseDate ? new Date(params.baseDate) : new Date();
  const start = new Date(base.getTime() + minDays * 86_400_000);
  const end = new Date(base.getTime() + maxDays * 86_400_000);

  return {
    zone,
    minDays,
    maxDays,
    estimatedStartDate: start.toISOString().slice(0, 10),
    estimatedEndDate: end.toISOString().slice(0, 10),
    labelBn: `${minDays}-${maxDays} কার্যদিবস`,
    labelEn: `${minDays}-${maxDays} business days`,
  };
}

export interface DemandForecastInput {
  soldLast30Days: number;
  currentStock: number;
  reservedStock?: number;
  leadTimeDays?: number;
  horizonDays?: number;
}

export interface DemandForecastResult {
  dailyVelocity: number;
  projectedDemand: number;
  availableStock: number;
  daysOfStockLeft: number | null;
  suggestedReorderQty: number;
  riskStatus: 'critical' | 'reorder_soon' | 'healthy' | 'no_movement';
}

export function computeDemandForecast(input: DemandForecastInput): DemandForecastResult {
  const horizonDays = Math.max(1, input.horizonDays ?? 30);
  const leadTimeDays = Math.max(1, input.leadTimeDays ?? 7);
  const availableStock = Math.max(0, input.currentStock - (input.reservedStock ?? 0));
  const dailyVelocity = Math.round((Math.max(0, input.soldLast30Days) / 30) * 100) / 100;

  if (dailyVelocity <= 0) {
    return {
      dailyVelocity: 0,
      projectedDemand: 0,
      availableStock,
      daysOfStockLeft: null,
      suggestedReorderQty: 0,
      riskStatus: 'no_movement',
    };
  }

  const projectedDemand = Math.ceil(dailyVelocity * horizonDays);
  const daysOfStockLeft = Math.round((availableStock / dailyVelocity) * 10) / 10;
  const targetCoverage = Math.ceil(dailyVelocity * (horizonDays + leadTimeDays));
  const suggestedReorderQty = Math.max(0, targetCoverage - availableStock);

  let riskStatus: DemandForecastResult['riskStatus'] = 'healthy';
  if (daysOfStockLeft <= leadTimeDays) {
    riskStatus = 'critical';
  } else if (daysOfStockLeft <= leadTimeDays * 2) {
    riskStatus = 'reorder_soon';
  }

  return {
    dailyVelocity,
    projectedDemand,
    availableStock,
    daysOfStockLeft,
    suggestedReorderQty,
    riskStatus,
  };
}

export interface ParsedAiSearchIntent {
  keywords: string[];
  minPrice?: number;
  maxPrice?: number;
  categoryHint?: string;
  brandHint?: string;
  sort?: 'price_asc' | 'price_desc' | 'newest' | 'best_selling' | 'highest_rated' | 'relevant';
  inStockOnly?: boolean;
}

export function parseAiSearchFilterPayload(rawText: string): ParsedAiSearchIntent {
  const cleaned = rawText
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();

  const parsed = JSON.parse(cleaned) as Record<string, unknown>;
  const keywords = Array.isArray(parsed.keywords)
    ? parsed.keywords.filter((k): k is string => typeof k === 'string' && k.trim().length > 0).slice(0, 8)
    : [];

  const validSorts = new Set(['price_asc', 'price_desc', 'newest', 'best_selling', 'highest_rated', 'relevant']);

  return {
    keywords,
    minPrice: typeof parsed.minPrice === 'number' && parsed.minPrice >= 0 ? parsed.minPrice : undefined,
    maxPrice: typeof parsed.maxPrice === 'number' && parsed.maxPrice >= 0 ? parsed.maxPrice : undefined,
    categoryHint: typeof parsed.categoryHint === 'string' ? parsed.categoryHint.trim() : undefined,
    brandHint: typeof parsed.brandHint === 'string' ? parsed.brandHint.trim() : undefined,
    sort: typeof parsed.sort === 'string' && validSorts.has(parsed.sort)
      ? (parsed.sort as ParsedAiSearchIntent['sort'])
      : undefined,
    inStockOnly: typeof parsed.inStockOnly === 'boolean' ? parsed.inStockOnly : undefined,
  };
}
