import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeDemandForecast,
  estimateDeliveryWindow,
  generateAutoSku,
  generateEan13Barcode,
  isValidEan13,
  parseAiSearchFilterPayload,
} from './skuAndEta';

describe('SKU, Barcode, Delivery ETA, Demand Forecast & AI Filter Utilities', () => {
  it('generates structured SKUs and valid EAN-13 barcodes with check digits', () => {
    const sku = generateAutoSku({ categoryCode: 'MOB', title: 'Samsung A55' });
    assert.match(sku, /^TW-MOB-SAMS-[0-9A-F]{4}$/);

    const barcode = generateEan13Barcode('123456789');
    assert.equal(barcode.length, 13);
    assert.equal(isValidEan13(barcode), true);
    assert.equal(isValidEan13('1234567890120'), false);
  });

  it('estimates delivery windows by Bangladesh zone and courier', () => {
    const fixedDate = new Date('2026-06-01T00:00:00Z');
    const inside = estimateDeliveryWindow({ division: 'Dhaka', district: 'Dhaka', baseDate: fixedDate });
    assert.equal(inside.zone, 'inside_dhaka');
    assert.equal(inside.minDays, 1);
    assert.equal(inside.maxDays, 2);
    assert.equal(inside.estimatedStartDate, '2026-06-02');
    assert.equal(inside.estimatedEndDate, '2026-06-03');

    const suburb = estimateDeliveryWindow({ division: 'Dhaka', district: 'Gazipur', baseDate: fixedDate });
    assert.equal(suburb.zone, 'dhaka_suburbs');
    assert.equal(suburb.minDays, 2);

    const outside = estimateDeliveryWindow({ division: 'Chattogram', district: 'Coxs Bazar', baseDate: fixedDate });
    assert.equal(outside.zone, 'outside_dhaka');
    assert.equal(outside.maxDays, 5);
  });

  it('computes demand forecast and reorder quantity accurately', () => {
    const critical = computeDemandForecast({
      soldLast30Days: 60,
      currentStock: 10,
      reservedStock: 2,
      leadTimeDays: 7,
      horizonDays: 30,
    });
    assert.equal(critical.dailyVelocity, 2);
    assert.equal(critical.availableStock, 8);
    assert.equal(critical.daysOfStockLeft, 4);
    assert.equal(critical.riskStatus, 'critical');
    assert.equal(critical.suggestedReorderQty, 66); // (30+7)*2 - 8

    const stagnant = computeDemandForecast({ soldLast30Days: 0, currentStock: 25 });
    assert.equal(stagnant.riskStatus, 'no_movement');
    assert.equal(stagnant.daysOfStockLeft, null);
  });

  it('parses fenced AI search filter JSON safely', () => {
    const parsed = parseAiSearchFilterPayload(
      '```json\n{"keywords":["cotton","panjabi"],"maxPrice":1500,"sort":"price_asc","inStockOnly":true}\n```'
    );
    assert.deepEqual(parsed.keywords, ['cotton', 'panjabi']);
    assert.equal(parsed.maxPrice, 1500);
    assert.equal(parsed.sort, 'price_asc');
    assert.equal(parsed.inStockOnly, true);
  });
});
