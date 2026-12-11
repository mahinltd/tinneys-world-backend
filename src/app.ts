import compression from 'compression';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import path from 'node:path';
import { env } from './config/env';
import { globalErrorHandler, notFoundHandler } from './middleware/errorHandler';
import { languageMiddleware } from './middleware/language';
import { maintenanceModeMiddleware } from './middleware/maintenance';
import { createRateLimiter } from './middleware/rateLimit';
import { redirect301Middleware } from './middleware/redirect';
import { sanitizeRequestMiddleware } from './middleware/validate';
import { addressesRouter } from './modules/addresses/addresses.routes';
import { adminRouter } from './modules/admin/admin.routes';
import { aiRouter } from './modules/ai/ai.routes';
import { aiAdminRouter } from './modules/ai/aiAdmin.routes';
import { authRouter } from './modules/auth/auth.routes';
import { cartRouter } from './modules/cart/cart.routes';
import { catalogRouter } from './modules/catalog/catalog.routes';
import { cmsRouter } from './modules/cms/cms.routes';
import { couriersRouter } from './modules/couriers/couriers.routes';
import { docsRouter } from './modules/docs/docs.routes';
import { inventoryRouter } from './modules/inventory/inventory.routes';
import { marketingRouter } from './modules/marketing/marketing.routes';
import { notificationsRouter } from './modules/notifications/notifications.routes';
import { ordersRouter } from './modules/orders/orders.routes';
import { paymentsRouter } from './modules/payments/payments.routes';
import { searchRouter } from './modules/search/search.routes';
import { seoRouter } from './modules/seo/seo.routes';
import { supportRouter } from './modules/support/support.routes';
import { usersRouter } from './modules/users/users.routes';

export function createApp() {
  const app = express();

  if (env.trustProxy) {
    app.set('trust proxy', 1);
  }

  // Security Headers & CSP (Section 66)
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com'],
          imgSrc: ["'self'", 'data:', 'https:'],
          connectSrc: ["'self'"],
        },
      },
      crossOriginEmbedderPolicy: false,
    })
  );

  // Strict Origin-Aware CORS (never wildcard '*' for credentialed requests)
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true);
        if (env.corsAllowedOrigins.includes(origin) || origin === env.appUrl) {
          return callback(null, true);
        }
        return callback(null, false);
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'Accept-Language',
        'X-Cart-Session',
        'X-API-Key',
        'Idempotency-Key',
        'X-Sensitive-Action-Token',
        'X-Requested-With',
      ],
    })
  );

  app.use(compression());
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));
  app.use(cookieParser(env.cookieSecret));

  // Localization, Guest Session, NoSQL Injection Sanitizer & Maintenance Guard
  app.use(languageMiddleware);
  app.use(sanitizeRequestMiddleware);
  app.use(maintenanceModeMiddleware);

  // Dynamic 301 SEO Redirects
  app.use(redirect301Middleware);

  // Static public folder (API Portal, PWA manifest, Service Worker, assets)
  const publicDir = path.resolve(process.cwd(), 'public');
  app.use(express.static(publicDir, { maxAge: env.isProduction ? '1d' : 0 }));

  // SEO & Social Open Graph Routes
  app.use('/', seoRouter);

  // Versioned REST API (/api/v1) with global baseline rate limiting
  const api = express.Router();
  api.use(createRateLimiter('api'));

  api.use('/', docsRouter);
  api.use('/auth', authRouter);
  api.use('/users', usersRouter);
  api.use('/admin/ai', aiAdminRouter);
  api.use('/admin', adminRouter);
  api.use('/ai', aiRouter);
  api.use('/addresses', addressesRouter);
  api.use('/catalog', catalogRouter);
  api.use('/search', searchRouter);
  api.use('/cart', cartRouter);
  api.use('/marketing', marketingRouter);
  api.use('/orders', ordersRouter);
  api.use('/inventory', inventoryRouter);
  api.use('/couriers', couriersRouter);
  api.use('/payments', paymentsRouter);
  api.use('/support', supportRouter);
  api.use('/notifications', notificationsRouter);
  api.use('/cms', cmsRouter);

  app.use('/api/v1', api);

  // 404 & Global Error Handler
  app.use(notFoundHandler);
  app.use(globalErrorHandler);

  return app;
}
