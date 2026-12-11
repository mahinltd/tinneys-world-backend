import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env';
import { PERMISSIONS } from '../../config/roles';
import { isMongoConnected } from '../../infrastructure/database/mongo';
import { cacheInvalidatePrefix } from '../../infrastructure/redis/client';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { AppError, asyncHandler } from '../../middleware/errorHandler';
import { requireDatabase, validateBody } from '../../middleware/validate';
import { Category } from '../../models/Category';
import { CmsPage, Redirect301, SiteConfig } from '../../models/Cms';
import { ApiKey, WebhookEndpoint, WebhookLog } from '../../models/Communication';
import { Campaign } from '../../models/Marketing';
import { Product } from '../../models/Product';
import { encryptSecret, escapeHtml, generateRandomToken, hashToken, isSafeExternalUrl } from '../../utils/security';

export const seoRouter = Router();

// --- Dynamic robots.txt (Section 49) ---
seoRouter.get(
  '/robots.txt',
  asyncHandler(async (_req, res) => {
    const siteConfig = isMongoConnected()
      ? await SiteConfig.findOne({ key: 'default' }).select('seoDefaults').lean()
      : null;
    const custom = siteConfig?.seoDefaults?.robotsTxtCustom;
    const body =
      custom ||
      `User-agent: *\nAllow: /\nDisallow: /api/v1/admin/\nSitemap: ${env.appUrl}/sitemap.xml\n`;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(body);
  })
);

// --- Dynamic XML Sitemap (Section 49) ---
seoRouter.get(
  '/sitemap.xml',
  asyncHandler(async (_req, res) => {
    const baseUrl = env.frontendUrl.replace(/\/$/, '');
    const urls: Array<{ loc: string; lastmod?: string }> = [{ loc: `${baseUrl}/` }];

    if (isMongoConnected()) {
      const [products, categories, campaigns, pages] = await Promise.all([
        Product.find({ isActive: true, visibility: 'public' }).select('slug updatedAt').limit(2000).lean(),
        Category.find({ isActive: true }).select('slug updatedAt').limit(500).lean(),
        Campaign.find({ isActive: true }).select('slug updatedAt').limit(200).lean(),
        CmsPage.find({ isPublished: true }).select('slug updatedAt').limit(500).lean(),
      ]);

      products.forEach((p) =>
        urls.push({ loc: `${baseUrl}/products/${p.slug}`, lastmod: p.updatedAt?.toISOString() })
      );
      categories.forEach((c) =>
        urls.push({ loc: `${baseUrl}/categories/${c.slug}`, lastmod: c.updatedAt?.toISOString() })
      );
      campaigns.forEach((c) =>
        urls.push({ loc: `${baseUrl}/campaigns/${c.slug}`, lastmod: c.updatedAt?.toISOString() })
      );
      pages.forEach((p) =>
        urls.push({ loc: `${baseUrl}/pages/${p.slug}`, lastmod: p.updatedAt?.toISOString() })
      );
    }

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
      .map(
        (u) =>
          `  <url><loc>${escapeHtml(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ''}</url>`
      )
      .join('\n')}\n</urlset>`;

    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.send(xml);
  })
);

// --- Open Graph & Social Sharing Preview HTML + JSON-LD Schema (Sections 48-49) ---
seoRouter.get(
  '/share/:type/:slug',
  asyncHandler(async (req, res) => {
    const { type, slug } = req.params;
    const lang = req.lang || 'bn';

    let title = env.appName;
    let description = "Tinney's World - Online Shopping in Bangladesh";
    let image = '';
    const canonical = `${env.frontendUrl.replace(/\/$/, '')}/${type}/${encodeURIComponent(slug)}`;
    let jsonLd: Record<string, unknown> = {
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: env.appName,
      url: env.frontendUrl,
    };

    if (isMongoConnected()) {
      if (type === 'product') {
        const p = await Product.findOne({ slug: slug.toLowerCase() }).lean();
        if (p) {
          title = p.seo?.metaTitle?.[lang] || p.name[lang] || p.name.en;
          description = p.seo?.metaDescription?.[lang] || p.shortDescription?.[lang] || description;
          image = p.seo?.ogImage || p.images?.[0]?.url || '';
          jsonLd = {
            '@context': 'https://schema.org',
            '@type': 'Product',
            name: title,
            image: image ? [image] : [],
            sku: p.sku,
            description,
            offers: {
              '@type': 'Offer',
              priceCurrency: 'BDT',
              price: p.discountPrice ?? p.regularPrice,
              availability:
                p.stock > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
              url: canonical,
            },
          };
        }
      } else if (type === 'campaign') {
        const c = await Campaign.findOne({ slug: slug.toLowerCase() }).lean();
        if (c) {
          title = c.seo?.metaTitle?.[lang] || c.name[lang] || c.name.en;
          description = c.seo?.metaDescription?.[lang] || c.description?.[lang] || description;
          image = c.seo?.ogImage || c.bannerUrl || '';
        }
      } else if (type === 'category') {
        const cat = await Category.findOne({ slug: slug.toLowerCase() }).lean();
        if (cat) {
          title = cat.seo?.metaTitle?.[lang] || cat.name[lang] || cat.name.en;
          description = cat.seo?.metaDescription?.[lang] || cat.description?.[lang] || description;
          image = cat.seo?.ogImage || cat.imageUrl || '';
        }
      }
    }

    const html = `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}" />
  <link rel="canonical" href="${escapeHtml(canonical)}" />
  <meta property="og:type" content="${type === 'product' ? 'product' : 'website'}" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta property="og:url" content="${escapeHtml(canonical)}" />
  ${image ? `<meta property="og:image" content="${escapeHtml(image)}" />` : ''}
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(title)}" />
  <meta name="twitter:description" content="${escapeHtml(description)}" />
  ${image ? `<meta name="twitter:image" content="${escapeHtml(image)}" />` : ''}
  <script type="application/ld+json">${JSON.stringify(jsonLd)}</script>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>
  <p>${escapeHtml(description)}</p>
  <a href="${escapeHtml(canonical)}">View on ${escapeHtml(env.appName)}</a>
</body>
</html>`;

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  })
);

// --- 301 Redirects Management ---
seoRouter.get(
  '/api/v1/seo/redirects',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SEO_MANAGE),
  asyncHandler(async (_req, res) => {
    const list = await Redirect301.find().sort({ createdAt: -1 }).lean();
    res.json({ success: true, data: list });
  })
);

seoRouter.post(
  '/api/v1/seo/redirects',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SEO_MANAGE),
  validateBody(
    z.object({
      fromPath: z.string().startsWith('/'),
      toPath: z.string().startsWith('/'),
      statusCode: z.enum(['301', '302']).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const rule = await Redirect301.create({
      fromPath: req.body.fromPath,
      toPath: req.body.toPath,
      statusCode: req.body.statusCode === '302' ? 302 : 301,
    });
    await cacheInvalidatePrefix('seo:redirects');
    res.status(201).json({ success: true, data: rule });
  })
);

// --- Server-Side Conversion Tracking (Meta CAPI & TikTok Events API - Section 50) ---
seoRouter.post(
  '/api/v1/analytics/track',
  validateBody(
    z.object({
      eventName: z.enum(['ViewContent', 'Search', 'AddToCart', 'InitiateCheckout', 'Purchase', 'CompleteRegistration']),
      eventId: z.string().min(4),
      consentGranted: z.boolean().default(true),
      sourceUrl: z.string().optional(),
      customData: z.record(z.string(), z.unknown()).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    if (!req.body.consentGranted) {
      return res.json({ success: true, skipped: 'consent_not_granted' });
    }

    const dispatched: string[] = [];

    // Meta Conversion API
    if (env.pixels.metaPixelId && env.pixels.metaCapiToken) {
      fetch(`https://graph.facebook.com/v19.0/${env.pixels.metaPixelId}/events?access_token=${env.pixels.metaCapiToken}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          data: [
            {
              event_name: req.body.eventName,
              event_time: Math.floor(Date.now() / 1000),
              event_id: req.body.eventId,
              action_source: 'website',
              event_source_url: req.body.sourceUrl,
              user_data: { client_ip_address: req.ip, client_user_agent: req.headers['user-agent'] },
              custom_data: req.body.customData || {},
            },
          ],
        }),
      }).catch(() => {});
      dispatched.push('meta_capi');
    }

    // TikTok Events API
    if (env.pixels.tiktokPixelId && env.pixels.tiktokEventsToken) {
      fetch('https://business-api.tiktok.com/open_api/v1.3/event/track/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Access-Token': env.pixels.tiktokEventsToken,
        },
        body: JSON.stringify({
          event_source: 'web',
          event_source_id: env.pixels.tiktokPixelId,
          data: [
            {
              event: req.body.eventName,
              event_id: req.body.eventId,
              event_time: Math.floor(Date.now() / 1000),
              context: { ip: req.ip, user_agent: req.headers['user-agent'] },
              properties: req.body.customData || {},
            },
          ],
        }),
      }).catch(() => {});
      dispatched.push('tiktok_events_api');
    }

    res.json({ success: true, data: { eventId: req.body.eventId, dispatched } });
  })
);

// --- API Keys & Outgoing Webhooks Management (Section 85) ---
seoRouter.get(
  '/api/v1/integrations/api-keys',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.WEBHOOKS_MANAGE),
  asyncHandler(async (_req, res) => {
    const keys = await ApiKey.find().select('-keyHash').sort({ createdAt: -1 }).lean();
    res.json({ success: true, data: keys });
  })
);

seoRouter.post(
  '/api/v1/integrations/api-keys',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.WEBHOOKS_MANAGE),
  validateBody(
    z.object({
      name: z.string().min(2),
      permissions: z.array(z.string()),
      expiresAt: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const plainKey = `tw_live_${generateRandomToken(24)}`;
    const doc = await ApiKey.create({
      name: req.body.name,
      keyPrefix: plainKey.slice(0, 14),
      keyHash: hashToken(plainKey),
      permissions: req.body.permissions,
      expiresAt: req.body.expiresAt ? new Date(req.body.expiresAt) : undefined,
      createdBy: req.auth!.userId,
    });
    res.status(201).json({
      success: true,
      warning: 'Store this API key safely; it will not be shown again.',
      data: { id: doc._id, name: doc.name, apiKey: plainKey, permissions: doc.permissions },
    });
  })
);

seoRouter.get(
  '/api/v1/integrations/webhooks',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.WEBHOOKS_MANAGE),
  asyncHandler(async (_req, res) => {
    const [endpoints, logs] = await Promise.all([
      WebhookEndpoint.find().select('-secretEncrypted').lean(),
      WebhookLog.find().sort({ createdAt: -1 }).limit(50).lean(),
    ]);
    res.json({ success: true, data: { endpoints, recentLogs: logs } });
  })
);

seoRouter.post(
  '/api/v1/integrations/webhooks',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.WEBHOOKS_MANAGE),
  validateBody(
    z.object({
      name: z.string().min(2),
      url: z.string().url(),
      events: z.array(z.string()).min(1),
      secret: z.string().min(8),
    })
  ),
  asyncHandler(async (req, res) => {
    if (!isSafeExternalUrl(req.body.url)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'UNSAFE_WEBHOOK_URL');
    }
    const endpoint = await WebhookEndpoint.create({
      name: req.body.name,
      url: req.body.url,
      events: req.body.events,
      secretEncrypted: encryptSecret(req.body.secret),
    });
    res.status(201).json({
      success: true,
      data: { id: endpoint._id, name: endpoint.name, url: endpoint.url, events: endpoint.events },
    });
  })
);
