import { env } from './env';

export type SupportedLang = 'bn' | 'en';

export interface LocalizedText {
  bn: string;
  en: string;
}

const MESSAGES: Record<string, LocalizedText> = {
  UNAUTHORIZED: {
    bn: 'অনুমতি নেই। অনুগ্রহ করে লগইন করুন।',
    en: 'Unauthorized. Please sign in.',
  },
  FORBIDDEN: {
    bn: 'এই কাজটি করার অনুমতি আপনার নেই।',
    en: 'You do not have permission to perform this action.',
  },
  SUPER_ADMIN_PROTECTED: {
    bn: 'সুপার অ্যাডমিন অ্যাকাউন্ট মুছে ফেলা বা অধিকার কমানো যাবে না।',
    en: 'Super Admin account cannot be deleted or downgraded.',
  },
  VALIDATION_ERROR: {
    bn: 'প্রদত্ত তথ্য সঠিক নয়। অনুগ্রহ করে যাচাই করুন।',
    en: 'Validation failed. Please check your input.',
  },
  NOT_FOUND: {
    bn: 'অনুরোধকৃত তথ্য পাওয়া যায়নি।',
    en: 'Requested resource was not found.',
  },
  RATE_LIMITED: {
    bn: 'অতিরিক্ত অনুরোধ পাঠানো হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।',
    en: 'Too many requests. Please try again later.',
  },
  OUT_OF_STOCK: {
    bn: 'দুঃখিত, এই পণ্যের পর্যাপ্ত স্টক নেই।',
    en: 'Sorry, insufficient stock available for this product.',
  },
  ORDER_PLACED: {
    bn: 'আপনার অর্ডার সফলভাবে গ্রহণ করা হয়েছে। শীঘ্রই আমাদের প্রতিনিধি আপনাকে কল করবেন।',
    en: 'Your order has been placed successfully. Our team will call you shortly to confirm.',
  },
  INVALID_CREDENTIALS: {
    bn: 'ইমেইল/মোবাইল অথবা পাসওয়ার্ড সঠিক নয়।',
    en: 'Invalid email/mobile or password.',
  },
  COUPON_INVALID: {
    bn: 'কুপন কোডটি সঠিক নয় বা মেয়াদ শেষ হয়ে গেছে।',
    en: 'Coupon code is invalid or expired.',
  },
  DUPLICATE_BOOKING: {
    bn: 'এই অর্ডারটি ইতিমধ্যেই কুরিয়ারে পাঠানো হয়েছে।',
    en: 'This order has already been submitted to a courier.',
  },
  DB_NOT_CONNECTED: {
    bn: 'ডাটাবেস সংযুক্ত নয়। অনুগ্রহ করে MONGODB_URI কনফিগার করুন।',
    en: 'Database is not connected. Please configure MONGODB_URI.',
  },
  CALL_PREFERENCE_PROMPT: {
    bn: 'আপনার Order নিশ্চিত করার জন্য আমরা আপনাকে ফোন করব। আপনি কখন ফোন পেতে স্বাচ্ছন্দ্যবোধ করবেন?',
    en: 'We will call you to confirm your order. When would you prefer to receive our call?',
  },
};

export function resolveLanguage(input?: string | null): SupportedLang {
  if (!input) return env.defaultLanguage;
  const lower = input.toLowerCase();
  if (lower.startsWith('en')) return 'en';
  if (lower.startsWith('bn')) return 'bn';
  return env.defaultLanguage;
}

export function t(key: string, lang: SupportedLang = env.defaultLanguage): string {
  const entry = MESSAGES[key];
  if (!entry) return key;
  return entry[lang] || entry.bn;
}

export function pickLocalized(
  value: { bn?: string; en?: string } | string | undefined,
  lang: SupportedLang
): string {
  if (!value) return '';
  if (typeof value === 'string') return value;
  return value[lang] || value.bn || value.en || '';
}
