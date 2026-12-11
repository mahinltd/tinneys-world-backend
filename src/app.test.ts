import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createApp } from './app';

describe('Express Backend HTTP Integration', () => {
  let server: http.Server;
  let baseUrl: string;

  before(async () => {
    const app = createApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind ephemeral test port');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('serves health endpoint with service metadata and integration overview', async () => {
    const res = await fetch(`${baseUrl}/api/v1/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      success: boolean;
      service: string;
      defaultLanguage: string;
      services: Record<string, unknown>;
    };
    assert.equal(body.success, true);
    assert.equal(body.service, 'tinneys-world-backend');
    assert.equal(body.defaultLanguage, 'bn');
    assert.ok('mongodb' in body.services);
    assert.ok('redis' in body.services);
    assert.ok('storage' in body.services);
    assert.ok('firebasePush' in body.services);
  });

  it('serves API integration specification with roles and endpoints', async () => {
    const res = await fetch(`${baseUrl}/api/v1/docs/spec`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      success: boolean;
      roles: string[];
      endpoints: Array<{ method: string; url: string }>;
    };
    assert.equal(body.success, true);
    assert.ok(body.roles.length >= 15);
    assert.ok(body.roles.includes('super_admin'));
    assert.ok(body.endpoints.length >= 70);
    const urls = body.endpoints.map((e) => `${e.method} ${e.url}`);
    for (const expected of [
      'GET /api/v1/cart/available-coupons',
      'POST /api/v1/marketing/gift-cards/validate',
      'GET /api/v1/orders/admin/verification-queue',
      'GET /api/v1/orders/admin/export.csv',
      'POST /api/v1/orders/admin/bulk-status',
      'POST /api/v1/couriers/estimate-fee',
      'GET /api/v1/couriers/admin/performance',
      'GET /api/v1/admin/reports/products',
      'GET /api/v1/admin/reports/customers',
      'POST /api/v1/catalog/products/bulk-update',
      'GET /api/v1/catalog/products/barcode/:barcode',
      'GET /api/v1/catalog/kits',
      'GET /api/v1/auth/sessions',
      'POST /api/v1/auth/admin/2fa/setup',
      'POST /api/v1/admin/approvals',
      'GET /api/v1/admin/branches',
      'GET /api/v1/admin/reports/demand-forecast',
      'GET /api/v1/admin/integrations-hub',
      'GET /api/v1/admin/system-health',
      'GET /api/v1/ai/status',
      'POST /api/v1/ai/search-assistant',
      'POST /api/v1/ai/recommendations',
      'POST /api/v1/ai/support-assistant',
      'POST /api/v1/ai/category-assistant',
      'POST /api/v1/ai/description-generator',
      'POST /api/v1/ai/review-sentiment',
      'POST /api/v1/ai/business-insights',
      'GET /api/v1/admin/ai/dashboard',
      'GET /api/v1/admin/ai/providers',
      'POST /api/v1/admin/ai/providers',
      'GET /api/v1/admin/ai/features',
      'GET /api/v1/admin/ai/usage',
      'GET /api/v1/admin/ai/queue',
    ]) {
      assert.ok(urls.includes(expected), `Missing endpoint in spec: ${expected}`);
    }
  });

  it('mounts new operational and AI endpoints cleanly instead of returning 404', async () => {
    const checks = await Promise.all([
      fetch(`${baseUrl}/api/v1/cart/available-coupons`),
      fetch(`${baseUrl}/api/v1/orders/admin/export.csv`),
      fetch(`${baseUrl}/api/v1/admin/reports/products`),
      fetch(`${baseUrl}/api/v1/admin/approvals`),
      fetch(`${baseUrl}/api/v1/admin/branches`),
      fetch(`${baseUrl}/api/v1/admin/system-health`),
      fetch(`${baseUrl}/api/v1/admin/ai/dashboard`),
      fetch(`${baseUrl}/api/v1/admin/ai/providers`),
      fetch(`${baseUrl}/api/v1/admin/ai/features`),
      fetch(`${baseUrl}/api/v1/admin/ai/usage`),
      fetch(`${baseUrl}/api/v1/admin/ai/queue`),
      fetch(`${baseUrl}/api/v1/catalog/kits`),
      fetch(`${baseUrl}/api/v1/catalog/collections`),
      fetch(`${baseUrl}/api/v1/cms/homepage/personalized`),
      fetch(`${baseUrl}/api/v1/cms/units-currencies`),
      fetch(`${baseUrl}/api/v1/marketing/popups/active`),
      fetch(`${baseUrl}/api/v1/ai/status`),
      fetch(`${baseUrl}/api/v1/ai/search-assistant`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'headphones' }),
      }),
      fetch(`${baseUrl}/api/v1/ai/category-assistant`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'skincare' }),
      }),
      fetch(`${baseUrl}/api/v1/ai/description-generator`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productName: 'Phone Case' }),
      }),
      fetch(`${baseUrl}/api/v1/couriers/estimate-fee`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ division: 'Dhaka', weightKg: 1, codAmount: 1000 }),
      }),
    ]);
    for (const r of checks) {
      assert.notEqual(r.status, 404);
    }

    const aiValidationRes = await fetch(`${baseUrl}/api/v1/ai/search-assistant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'a' }),
    });
    assert.ok(aiValidationRes.status === 400 || aiValidationRes.status === 503);
  });

  it('serves dynamic robots.txt, sitemap.xml, and PWA manifest', async () => {
    const [robotsRes, sitemapRes, manifestRes] = await Promise.all([
      fetch(`${baseUrl}/robots.txt`),
      fetch(`${baseUrl}/sitemap.xml`),
      fetch(`${baseUrl}/manifest.webmanifest`),
    ]);

    assert.equal(robotsRes.status, 200);
    assert.ok((await robotsRes.text()).includes('Disallow: /api/v1/admin/'));

    assert.equal(sitemapRes.status, 200);
    const xml = await sitemapRes.text();
    assert.ok(xml.includes('<urlset'));

    assert.equal(manifestRes.status, 200);
    const manifest = (await manifestRes.json()) as { name: string };
    assert.ok(manifest.name.length > 0);
  });

  it('escapes HTML safely in Open Graph share preview route', async () => {
    const res = await fetch(`${baseUrl}/share/product/%3Cscript%3Ealert(1)%3C%2Fscript%3E`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(!html.includes('<script>alert(1)</script>'));
    assert.ok(html.includes('application/ld+json'));
  });

  it('respects Bangla default and English switching on localized errors', async () => {
    const bnRes = await fetch(`${baseUrl}/api/v1/non-existent-route`);
    assert.equal(bnRes.status, 404);
    const bnJson = (await bnRes.json()) as { success: boolean; code: string; message: string };
    assert.equal(bnJson.success, false);
    assert.equal(bnJson.code, 'NOT_FOUND');
    assert.ok(/[\u0980-\u09FF]/.test(bnJson.message));

    const enRes = await fetch(`${baseUrl}/api/v1/non-existent-route`, {
      headers: { 'Accept-Language': 'en' },
    });
    assert.equal(enRes.status, 404);
    const enJson = (await enRes.json()) as { success: boolean; code: string; message: string };
    assert.equal(enJson.code, 'NOT_FOUND');
    assert.equal(enJson.message, 'Requested resource was not found.');
  });

  it('returns 503 DB_NOT_CONNECTED cleanly on DB-dependent endpoints when MongoDB is not configured', async () => {
    const res = await fetch(`${baseUrl}/api/v1/catalog/products`, {
      headers: { 'Accept-Language': 'en' },
    });
    assert.equal(res.status, 503);
    const json = (await res.json()) as { success: boolean; code: string };
    assert.equal(json.success, false);
    assert.equal(json.code, 'DB_NOT_CONNECTED');
  });

  it('respects consentGranted flag on server-side analytics tracking', async () => {
    const skippedRes = await fetch(`${baseUrl}/api/v1/analytics/track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventName: 'ViewContent',
        eventId: 'evt-1234',
        consentGranted: false,
      }),
    });
    assert.equal(skippedRes.status, 200);
    const skippedJson = (await skippedRes.json()) as { skipped: string };
    assert.equal(skippedJson.skipped, 'consent_not_granted');
  });

  it('serves the interactive API Integration Portal on /', async () => {
    const res = await fetch(`${baseUrl}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes("Tinney's World"));
  });
});
