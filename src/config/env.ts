import dotenv from 'dotenv';
import crypto from 'node:crypto';

dotenv.config();

const parseIntEnv = (key: string, fallback: number): number => {
  const raw = process.env[key];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const parseBoolEnv = (key: string, fallback: boolean): boolean => {
  const raw = process.env[key];
  if (raw === undefined || raw === '') return fallback;
  return raw.toLowerCase() === 'true' || raw === '1';
};

const parseListEnv = (key: string, fallback: string[]): string[] => {
  const raw = process.env[key];
  if (!raw || !raw.trim()) return fallback;
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
};

// Ephemeral in-memory fallback keys when process.env secrets are not yet set
// Ensures server boots cleanly in dev/preview while never hardcoding static secrets
const ephemeralJwtAccessSecret = crypto.randomBytes(32).toString('hex');
const ephemeralJwtRefreshSecret = crypto.randomBytes(32).toString('hex');
const ephemeralCookieSecret = crypto.randomBytes(32).toString('hex');
const ephemeralEncryptionKey = crypto.randomBytes(32).toString('hex');

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  port: parseIntEnv('PORT', 3000),
  appName: process.env.APP_NAME || "Tinney's World",
  appUrl: process.env.APP_URL || 'http://localhost:3000',
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:5173',
  corsAllowedOrigins: parseListEnv('CORS_ALLOWED_ORIGINS', [
    'http://localhost:3000',
    'http://localhost:5173',
  ]),
  defaultLanguage: (process.env.DEFAULT_LANGUAGE === 'en' ? 'en' : 'bn') as 'bn' | 'en',
  supportedLanguages: parseListEnv('SUPPORTED_LANGUAGES', ['bn', 'en']),
  trustProxy: parseBoolEnv('TRUST_PROXY', true),

  mongodb: {
    uri: process.env.MONGODB_URI || '',
    readReplicaUri: process.env.MONGODB_READ_REPLICA_URI || '',
    poolSize: parseIntEnv('MONGODB_POOL_SIZE', 20),
  },

  redis: {
    url: process.env.REDIS_URL || '',
    keyPrefix: process.env.REDIS_KEY_PREFIX || 'tinneys:',
  },

  jwt: {
    accessSecret: process.env.JWT_ACCESS_SECRET || ephemeralJwtAccessSecret,
    refreshSecret: process.env.JWT_REFRESH_SECRET || ephemeralJwtRefreshSecret,
    accessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '15m',
    refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '30d',
  },

  cookieSecret: process.env.COOKIE_SECRET || ephemeralCookieSecret,
  encryptionKey: process.env.ENCRYPTION_KEY || ephemeralEncryptionKey,

  superAdmin: {
    name: process.env.SUPER_ADMIN_NAME || '',
    email: process.env.SUPER_ADMIN_EMAIL || '',
    mobile: process.env.SUPER_ADMIN_MOBILE || '',
    password: process.env.SUPER_ADMIN_PASSWORD || '',
    recoveryKey: process.env.SUPER_ADMIN_RECOVERY_KEY || '',
  },

  googleOAuth: {
    clientId: process.env.GOOGLE_CLIENT_ID || '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    redirectUri: process.env.GOOGLE_REDIRECT_URI || '',
  },

  storage: {
    provider: (process.env.STORAGE_PROVIDER === 'r2' ? 'r2' : 'cloudinary') as 'cloudinary' | 'r2',
    maxUploadSizeMb: parseIntEnv('MAX_UPLOAD_SIZE_MB', 10),
    cloudinary: {
      cloudName: process.env.CLOUDINARY_CLOUD_NAME || '',
      apiKey: process.env.CLOUDINARY_API_KEY || '',
      apiSecret: process.env.CLOUDINARY_API_SECRET || '',
      folder: process.env.CLOUDINARY_FOLDER || 'tinneys-world',
    },
    r2: {
      accountId: process.env.R2_ACCOUNT_ID || '',
      accessKeyId: process.env.R2_ACCESS_KEY_ID || '',
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || '',
      bucketName: process.env.R2_BUCKET_NAME || '',
      publicBaseUrl: process.env.R2_PUBLIC_BASE_URL || '',
      endpoint: process.env.R2_ENDPOINT || '',
    },
  },

  resend: {
    apiKey: process.env.RESEND_API_KEY || '',
    fromEmail: process.env.RESEND_FROM_EMAIL || "Tinney's World <noreply@tinneysworld.com>",
  },

  firebase: {
    projectId: process.env.FIREBASE_PROJECT_ID || '',
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL || '',
    privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
  },

  sms: {
    provider: process.env.SMS_PROVIDER || 'none',
    apiUrl: process.env.SMS_API_URL || '',
    apiKey: process.env.SMS_API_KEY || '',
    senderId: process.env.SMS_SENDER_ID || '',
    whatsappApiUrl: process.env.WHATSAPP_API_URL || '',
    whatsappAccessToken: process.env.WHATSAPP_ACCESS_TOKEN || '',
  },

  logs: {
    auditLogTtlDays: Math.max(1, parseIntEnv('AUDIT_LOG_TTL_DAYS', 90)),
    smsLogTtlDays: Math.max(1, parseIntEnv('SMS_LOG_TTL_DAYS', 30)),
    notificationTtlDays: Math.max(1, parseIntEnv('NOTIFICATION_TTL_DAYS', 30)),
    renewIntervalMinutes: Math.max(1, parseIntEnv('LOG_RENEW_INTERVAL_MINUTES', 60)),
  },

  workers: {
    abandonedCartDelayMinutes: Math.max(5, parseIntEnv('ABANDONED_CART_DELAY_MINUTES', 60)),
    courierSyncIntervalMinutes: Math.max(5, parseIntEnv('COURIER_SYNC_INTERVAL_MINUTES', 30)),
    backupExportEnabled: parseBoolEnv('BACKUP_EXPORT_ENABLED', true),
  },

  defaults: {
    currency: process.env.DEFAULT_CURRENCY || 'BDT',
    vatPercent: parseIntEnv('DEFAULT_VAT_PERCENT', 0),
    insideDhakaCharge: parseIntEnv('DEFAULT_INSIDE_DHAKA_CHARGE', 60),
    outsideDhakaCharge: parseIntEnv('DEFAULT_OUTSIDE_DHAKA_CHARGE', 120),
  },

  rateLimit: {
    windowMs: parseIntEnv('RATE_LIMIT_WINDOW_MS', 60_000),
    apiMax: parseIntEnv('RATE_LIMIT_API_MAX', 120),
    authMax: parseIntEnv('RATE_LIMIT_AUTH_MAX', 10),
    adminAuthMax: parseIntEnv('RATE_LIMIT_ADMIN_AUTH_MAX', 5),
    searchMax: parseIntEnv('RATE_LIMIT_SEARCH_MAX', 60),
    checkoutMax: parseIntEnv('RATE_LIMIT_CHECKOUT_MAX', 20),
    orderMax: parseIntEnv('RATE_LIMIT_ORDER_MAX', 10),
    couponMax: parseIntEnv('RATE_LIMIT_COUPON_MAX', 20),
    reviewMax: parseIntEnv('RATE_LIMIT_REVIEW_MAX', 10),
    contactMax: parseIntEnv('RATE_LIMIT_CONTACT_MAX', 10),
  },

  couriers: {
    pathao: {
      baseUrl: process.env.PATHAO_BASE_URL || 'https://api-hermes.pathao.com',
      clientId: process.env.PATHAO_CLIENT_ID || '',
      clientSecret: process.env.PATHAO_CLIENT_SECRET || '',
      username: process.env.PATHAO_USERNAME || '',
      password: process.env.PATHAO_PASSWORD || '',
      storeId: process.env.PATHAO_STORE_ID || '',
    },
    steadfast: {
      baseUrl: process.env.STEADFAST_BASE_URL || 'https://portal.packzy.com/api/v1',
      apiKey: process.env.STEADFAST_API_KEY || '',
      secretKey: process.env.STEADFAST_SECRET_KEY || '',
    },
    redx: {
      baseUrl: process.env.REDX_BASE_URL || 'https://openapi.redx.com.bd/v1.0.0-beta',
      apiToken: process.env.REDX_API_TOKEN || '',
    },
    paperfly: {
      baseUrl: process.env.PAPERFLY_BASE_URL || 'https://api.paperfly.com.bd',
      username: process.env.PAPERFLY_USERNAME || '',
      password: process.env.PAPERFLY_PASSWORD || '',
      apiKey: process.env.PAPERFLY_API_KEY || '',
    },
    ecourier: {
      baseUrl: process.env.ECOURIER_BASE_URL || 'https://backoffice.ecourier.com.bd/api',
      apiKey: process.env.ECOURIER_API_KEY || '',
      apiSecret: process.env.ECOURIER_API_SECRET || '',
      userId: process.env.ECOURIER_USER_ID || '',
    },
  },

  payments: {
    bkash: {
      baseUrl: process.env.BKASH_BASE_URL || '',
      appKey: process.env.BKASH_APP_KEY || '',
      appSecret: process.env.BKASH_APP_SECRET || '',
      username: process.env.BKASH_USERNAME || '',
      password: process.env.BKASH_PASSWORD || '',
    },
    nagad: {
      baseUrl: process.env.NAGAD_BASE_URL || '',
      merchantId: process.env.NAGAD_MERCHANT_ID || '',
      publicKey: process.env.NAGAD_PUBLIC_KEY || '',
      privateKey: process.env.NAGAD_PRIVATE_KEY || '',
    },
    sslcommerz: {
      storeId: process.env.SSLCOMMERZ_STORE_ID || '',
      storePassword: process.env.SSLCOMMERZ_STORE_PASSWORD || '',
      sandbox: parseBoolEnv('SSLCOMMERZ_SANDBOX', true),
    },
    aamarpay: {
      storeId: process.env.AAMARPAY_STORE_ID || '',
      signatureKey: process.env.AAMARPAY_SIGNATURE_KEY || '',
      sandbox: parseBoolEnv('AAMARPAY_SANDBOX', true),
    },
  },

  pixels: {
    metaPixelId: process.env.META_PIXEL_ID || '',
    metaCapiToken: process.env.META_CAPI_ACCESS_TOKEN || '',
    tiktokPixelId: process.env.TIKTOK_PIXEL_ID || '',
    tiktokEventsToken: process.env.TIKTOK_EVENTS_ACCESS_TOKEN || '',
    ga4MeasurementId: process.env.GA4_MEASUREMENT_ID || '',
    gtmContainerId: process.env.GTM_CONTAINER_ID || '',
  },

  ai: {
    cacheTtlSeconds: Math.max(0, parseIntEnv('AI_CACHE_TTL_SECONDS', 300)),
    queueIntervalSeconds: Math.max(10, parseIntEnv('AI_QUEUE_INTERVAL_SECONDS', 30)),
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    groqApiKey: process.env.GROQ_API_KEY || '',
    openrouterApiKey: process.env.OPENROUTER_API_KEY || '',
    cloudflareAccountId: process.env.CLOUDFLARE_AI_ACCOUNT_ID || '',
    cloudflareApiToken: process.env.CLOUDFLARE_AI_API_TOKEN || '',
    cohereApiKey: process.env.COHERE_API_KEY || '',
    sambanovaApiKey: process.env.SAMBANOVA_API_KEY || '',
    nvidiaNimApiKey: process.env.NVIDIA_NIM_API_KEY || '',
  },
} as const;

