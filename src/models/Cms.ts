import mongoose, { Schema, type Document } from 'mongoose';

export interface ISiteConfig extends Document {
  key: string; // singleton 'default'
  branding: {
    websiteName: { bn: string; en: string };
    logoUrl: string;
    darkLogoUrl?: string;
    faviconUrl?: string;
    primaryColor: string;
    secondaryColor: string;
    colorPalette: Record<string, string>;
    fontFamily: string;
    baseFontSizePx: number;
    buttonStyle: 'rounded' | 'pill' | 'square';
    borderRadiusPx: number;
    themeMode: 'light' | 'dark' | 'system';
  };
  header: {
    announcementBar: {
      enabled: boolean;
      text: { bn: string; en: string };
      linkUrl?: string;
      backgroundColor?: string;
      textColor?: string;
    };
    navigationMenu: Array<{
      label: { bn: string; en: string };
      url: string;
      order: number;
      children?: Array<{ label: { bn: string; en: string }; url: string }>;
    }>;
    megaMenu: Array<{
      id: string;
      title: { bn: string; en: string };
      url: string;
      order: number;
      featuredImageUrl?: string;
      columns: Array<{
        heading: { bn: string; en: string };
        links: Array<{ label: { bn: string; en: string }; url: string; badge?: string }>;
      }>;
    }>;
    showSearchBar: boolean;
    showCart: boolean;
    showAccount: boolean;
  };
  footer: {
    description: { bn: string; en: string };
    contactPhone: string;
    contactEmail: string;
    whatsappNumber?: string;
    messengerLink?: string;
    address: { bn: string; en: string };
    socialLinks: Array<{ platform: string; url: string }>;
    usefulLinks: Array<{ label: { bn: string; en: string }; url: string }>;
    policyLinks: Array<{ label: { bn: string; en: string }; url: string }>;
    copyrightText: { bn: string; en: string };
    showNewsletter: boolean;
  };
  businessRules: {
    defaultLanguage: 'bn' | 'en';
    currency: string;
    vatPercent: number;
    insideDhakaCharge: number;
    outsideDhakaCharge: number;
    freeDeliveryMinOrderAmount: number;
    guestCheckoutEnabled: boolean;
    manualVerificationRequired: boolean;
    otpVerificationEnabled: boolean;
    highValueCodThresholdBdt: number;
    loyaltyPointsPer100Bdt: number;
    activeStorageProvider: 'cloudinary' | 'r2';
    smsProvider: string;
    invoiceBusinessName: string;
    invoiceAddress: string;
    invoicePhone: string;
    invoiceEmail: string;
    customOrderStatuses: Array<{ key: string; label: { bn: string; en: string }; color?: string; isFinal?: boolean }>;
    currencies: Array<{ code: string; symbol: string; rateFromBdt: number; isActive: boolean }>;
    measurementUnits: Array<{ code: string; label: { bn: string; en: string } }>;
  };
  maintenanceMode: {
    enabled: boolean;
    message: { bn: string; en: string };
    allowedIps: string[];
    estimatedResumeAt?: Date;
  };
  retentionPolicy: {
    auditLogTtlDays: number;
    smsLogTtlDays: number;
    notificationTtlDays: number;
    securityEventTtlDays: number;
  };
  seoDefaults: {
    metaTitle: { bn: string; en: string };
    metaDescription: { bn: string; en: string };
    ogImageUrl?: string;
    googleSearchConsoleVerification?: string;
    robotsTxtCustom?: string;
    organizationSchema?: Record<string, unknown>;
  };
  pixels: {
    metaPixelId?: string;
    tiktokPixelId?: string;
    ga4MeasurementId?: string;
    gtmContainerId?: string;
    googleAdsConversionId?: string;
    serverSideTrackingEnabled: boolean;
  };
  rateLimits: Record<string, number>;
  updatedAt: Date;
}

const SiteConfigSchema = new Schema<ISiteConfig>(
  {
    key: { type: String, required: true, unique: true, default: 'default' },
    branding: {
      websiteName: { bn: { type: String, default: "টিনি'স ওয়ার্ল্ড" }, en: { type: String, default: "Tinney's World" } },
      logoUrl: { type: String, default: '' },
      darkLogoUrl: { type: String, default: '' },
      faviconUrl: { type: String, default: '' },
      primaryColor: { type: String, default: '#0F766E' },
      secondaryColor: { type: String, default: '#F59E0B' },
      colorPalette: { type: Map, of: String, default: {} },
      fontFamily: { type: String, default: 'Hind Siliguri, Inter, sans-serif' },
      baseFontSizePx: { type: Number, default: 16 },
      buttonStyle: { type: String, enum: ['rounded', 'pill', 'square'], default: 'rounded' },
      borderRadiusPx: { type: Number, default: 10 },
      themeMode: { type: String, enum: ['light', 'dark', 'system'], default: 'light' },
    },
    header: {
      announcementBar: {
        enabled: { type: Boolean, default: true },
        text: {
          bn: { type: String, default: 'সারা বাংলাদেশে দ্রুত হোম ডেলিভারি ও ক্যাশ অন ডেলিভারি সুবিধা!' },
          en: { type: String, default: 'Fast nationwide home delivery & Cash on Delivery across Bangladesh!' },
        },
        linkUrl: String,
        backgroundColor: { type: String, default: '#0F766E' },
        textColor: { type: String, default: '#FFFFFF' },
      },
      navigationMenu: { type: [Schema.Types.Mixed], default: [] },
      megaMenu: { type: [Schema.Types.Mixed], default: [] },
      showSearchBar: { type: Boolean, default: true },
      showCart: { type: Boolean, default: true },
      showAccount: { type: Boolean, default: true },
    },
    footer: {
      description: {
        bn: { type: String, default: 'বাংলাদেশের বিশ্বস্ত অনলাইন শপিং প্ল্যাটফর্ম।' },
        en: { type: String, default: 'Trusted online shopping platform in Bangladesh.' },
      },
      contactPhone: { type: String, default: '' },
      contactEmail: { type: String, default: '' },
      whatsappNumber: { type: String, default: '' },
      messengerLink: { type: String, default: '' },
      address: { bn: { type: String, default: 'ঢাকা, বাংলাদেশ' }, en: { type: String, default: 'Dhaka, Bangladesh' } },
      socialLinks: { type: [Schema.Types.Mixed], default: [] },
      usefulLinks: { type: [Schema.Types.Mixed], default: [] },
      policyLinks: { type: [Schema.Types.Mixed], default: [] },
      copyrightText: {
        bn: { type: String, default: "© Tinney's World. সর্বস্বত্ব সংরক্ষিত।" },
        en: { type: String, default: "© Tinney's World. All rights reserved." },
      },
      showNewsletter: { type: Boolean, default: true },
    },
    businessRules: {
      defaultLanguage: { type: String, enum: ['bn', 'en'], default: 'bn' },
      currency: { type: String, default: 'BDT' },
      vatPercent: { type: Number, default: 0 },
      insideDhakaCharge: { type: Number, default: 60 },
      outsideDhakaCharge: { type: Number, default: 120 },
      freeDeliveryMinOrderAmount: { type: Number, default: 0 },
      guestCheckoutEnabled: { type: Boolean, default: true },
      manualVerificationRequired: { type: Boolean, default: true },
      otpVerificationEnabled: { type: Boolean, default: false },
      highValueCodThresholdBdt: { type: Number, default: 15000 },
      loyaltyPointsPer100Bdt: { type: Number, default: 1 },
      activeStorageProvider: { type: String, enum: ['cloudinary', 'r2'], default: 'cloudinary' },
      smsProvider: { type: String, default: 'none' },
      invoiceBusinessName: { type: String, default: "Tinney's World" },
      invoiceAddress: { type: String, default: 'Dhaka, Bangladesh' },
      invoicePhone: { type: String, default: '' },
      invoiceEmail: { type: String, default: '' },
      customOrderStatuses: { type: [Schema.Types.Mixed], default: [] },
      currencies: {
        type: [Schema.Types.Mixed],
        default: [
          { code: 'BDT', symbol: '৳', rateFromBdt: 1, isActive: true },
          { code: 'USD', symbol: '$', rateFromBdt: 0.0084, isActive: false },
        ],
      },
      measurementUnits: {
        type: [Schema.Types.Mixed],
        default: [
          { code: 'pcs', label: { bn: 'পিস', en: 'Piece' } },
          { code: 'kg', label: { bn: 'কেজি', en: 'Kilogram' } },
          { code: 'gm', label: { bn: 'গ্রাম', en: 'Gram' } },
          { code: 'ltr', label: { bn: 'লিটার', en: 'Litre' } },
        ],
      },
    },
    maintenanceMode: {
      enabled: { type: Boolean, default: false },
      message: {
        bn: { type: String, default: 'সাইট রক্ষণাবেক্ষণের কাজ চলছে। শীঘ্রই ফিরে আসছি।' },
        en: { type: String, default: 'Site is under scheduled maintenance. We will be back shortly.' },
      },
      allowedIps: { type: [String], default: [] },
      estimatedResumeAt: Date,
    },
    retentionPolicy: {
      auditLogTtlDays: { type: Number, default: 90 },
      smsLogTtlDays: { type: Number, default: 30 },
      notificationTtlDays: { type: Number, default: 30 },
      securityEventTtlDays: { type: Number, default: 90 },
    },
    seoDefaults: {
      metaTitle: { bn: { type: String, default: "Tinney's World" }, en: { type: String, default: "Tinney's World" } },
      metaDescription: { bn: { type: String, default: '' }, en: { type: String, default: '' } },
      ogImageUrl: String,
      googleSearchConsoleVerification: String,
      robotsTxtCustom: String,
      organizationSchema: Schema.Types.Mixed,
    },
    pixels: {
      metaPixelId: String,
      tiktokPixelId: String,
      ga4MeasurementId: String,
      gtmContainerId: String,
      googleAdsConversionId: String,
      serverSideTrackingEnabled: { type: Boolean, default: true },
    },
    rateLimits: { type: Map, of: Number, default: {} },
  },
  { timestamps: true }
);

export const SiteConfig = mongoose.model<ISiteConfig>('SiteConfig', SiteConfigSchema);

export interface IHomepageSection extends Document {
  sectionType:
    | 'hero'
    | 'main_banner'
    | 'promotional_banner'
    | 'image_slider'
    | 'category_section'
    | 'featured_products'
    | 'new_arrivals'
    | 'best_selling'
    | 'trending_products'
    | 'special_offers'
    | 'flash_sale'
    | 'combo_products'
    | 'recommended_products'
    | 'featured_brands'
    | 'campaign_section'
    | 'recently_viewed'
    | 'customer_reviews'
    | 'newsletter'
    | 'custom_content';
  title: { bn: string; en: string };
  description?: { bn?: string; en?: string };
  displayOrder: number;
  displayPosition: 'top' | 'middle' | 'bottom';
  isEnabled: boolean;
  visibility: 'all' | 'desktop' | 'mobile';
  desktopImageUrl?: string;
  mobileImageUrl?: string;
  backgroundColor?: string;
  productIds: mongoose.Types.ObjectId[];
  categoryIds: mongoose.Types.ObjectId[];
  customPayload?: Record<string, unknown>;
  startDate?: Date;
  endDate?: Date;
}

const HomepageSectionSchema = new Schema<IHomepageSection>(
  {
    sectionType: { type: String, required: true },
    title: { bn: { type: String, required: true }, en: { type: String, required: true } },
    description: { bn: String, en: String },
    displayOrder: { type: Number, default: 0, index: true },
    displayPosition: { type: String, enum: ['top', 'middle', 'bottom'], default: 'middle' },
    isEnabled: { type: Boolean, default: true, index: true },
    visibility: { type: String, enum: ['all', 'desktop', 'mobile'], default: 'all' },
    desktopImageUrl: String,
    mobileImageUrl: String,
    backgroundColor: String,
    productIds: [{ type: Schema.Types.ObjectId, ref: 'Product' }],
    categoryIds: [{ type: Schema.Types.ObjectId, ref: 'Category' }],
    customPayload: Schema.Types.Mixed,
    startDate: Date,
    endDate: Date,
  },
  { timestamps: true }
);

export const HomepageSection = mongoose.model<IHomepageSection>(
  'HomepageSection',
  HomepageSectionSchema
);

export interface ICmsPage extends Document {
  slug: string;
  pageType: 'about' | 'contact' | 'privacy_policy' | 'terms' | 'return_policy' | 'refund_policy' | 'delivery_policy' | 'faq' | 'blog' | 'custom_landing';
  title: { bn: string; en: string };
  content: { bn: string; en: string };
  featuredImageUrl?: string;
  isPublished: boolean;
  publishAt?: Date;
  unpublishAt?: Date;
  seo: {
    metaTitle?: { bn?: string; en?: string };
    metaDescription?: { bn?: string; en?: string };
    ogImage?: string;
    canonicalUrl?: string;
  };
  createdAt: Date;
  updatedAt: Date;
}

const CmsPageSchema = new Schema<ICmsPage>(
  {
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    pageType: { type: String, required: true, index: true },
    title: { bn: { type: String, required: true }, en: { type: String, required: true } },
    content: { bn: { type: String, default: '' }, en: { type: String, default: '' } },
    featuredImageUrl: String,
    isPublished: { type: Boolean, default: true, index: true },
    publishAt: Date,
    unpublishAt: Date,
    seo: {
      metaTitle: { bn: String, en: String },
      metaDescription: { bn: String, en: String },
      ogImage: String,
      canonicalUrl: String,
    },
  },
  { timestamps: true }
);

export const CmsPage = mongoose.model<ICmsPage>('CmsPage', CmsPageSchema);

export interface IRedirect301 extends Document {
  fromPath: string;
  toPath: string;
  statusCode: 301 | 302;
  isActive: boolean;
}

const Redirect301Schema = new Schema<IRedirect301>(
  {
    fromPath: { type: String, required: true, unique: true, trim: true },
    toPath: { type: String, required: true, trim: true },
    statusCode: { type: Number, enum: [301, 302], default: 301 },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true }
);

export const Redirect301 = mongoose.model<IRedirect301>('Redirect301', Redirect301Schema);

export interface ISearchConfig extends Document {
  key: string;
  synonyms: Array<{ keyword: string; relatedKeywords: string[] }>;
  popularSearches: string[];
  recommendedQueries: string[];
  rankingWeights: {
    nameMatch: number;
    skuMatch: number;
    soldCount: number;
    rating: number;
  };
}

const SearchConfigSchema = new Schema<ISearchConfig>(
  {
    key: { type: String, default: 'default', unique: true },
    synonyms: [{ keyword: String, relatedKeywords: [String] }],
    popularSearches: [String],
    recommendedQueries: [String],
    rankingWeights: {
      nameMatch: { type: Number, default: 10 },
      skuMatch: { type: Number, default: 15 },
      soldCount: { type: Number, default: 2 },
      rating: { type: Number, default: 3 },
    },
  },
  { timestamps: true }
);

export const SearchConfig = mongoose.model<ISearchConfig>('SearchConfig', SearchConfigSchema);

export interface IFeatureFlag extends Document {
  key: string;
  name: string;
  description?: string;
  isEnabled: boolean;
  rolloutSegments: string[]; // empty = all users
  isExperimental: boolean;
  updatedBy?: mongoose.Types.ObjectId;
}

const FeatureFlagSchema = new Schema<IFeatureFlag>(
  {
    key: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true },
    description: String,
    isEnabled: { type: Boolean, default: false },
    rolloutSegments: [String],
    isExperimental: { type: Boolean, default: false },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

export const FeatureFlag = mongoose.model<IFeatureFlag>('FeatureFlag', FeatureFlagSchema);
