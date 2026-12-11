import mongoose, { Schema, type Document } from 'mongoose';

export interface ICampaign extends Document {
  name: { bn: string; en: string };
  slug: string;
  description?: { bn?: string; en?: string };
  bannerUrl?: string;
  mobileBannerUrl?: string;
  logoUrl?: string;
  startDate: Date;
  endDate: Date;
  productIds: mongoose.Types.ObjectId[];
  categoryIds: mongoose.Types.ObjectId[];
  brandIds: mongoose.Types.ObjectId[];
  targetSegments: string[];
  discountPercent?: number;
  couponCode?: string;
  freeDelivery: boolean;
  isActive: boolean;
  metrics: {
    visits: number;
    ordersCount: number;
    revenue: number;
  };
  landingPageBlocks: Array<{
    id: string;
    type:
      | 'banner'
      | 'slider'
      | 'product_grid'
      | 'product_carousel'
      | 'countdown_timer'
      | 'offer_section'
      | 'category_section'
      | 'promotional_text'
      | 'custom_content';
    order: number;
    title?: { bn?: string; en?: string };
    config: Record<string, unknown>;
  }>;
  seo: {
    metaTitle?: { bn?: string; en?: string };
    metaDescription?: { bn?: string; en?: string };
    ogImage?: string;
  };
  createdAt: Date;
  updatedAt: Date;
}

const CampaignSchema = new Schema<ICampaign>(
  {
    name: { bn: { type: String, required: true }, en: { type: String, required: true } },
    slug: { type: String, required: true, unique: true, lowercase: true },
    description: { bn: String, en: String },
    bannerUrl: String,
    mobileBannerUrl: String,
    logoUrl: String,
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    productIds: [{ type: Schema.Types.ObjectId, ref: 'Product' }],
    categoryIds: [{ type: Schema.Types.ObjectId, ref: 'Category' }],
    brandIds: [{ type: Schema.Types.ObjectId, ref: 'Brand' }],
    targetSegments: [{ type: String }],
    discountPercent: Number,
    couponCode: String,
    freeDelivery: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true, index: true },
    metrics: {
      visits: { type: Number, default: 0 },
      ordersCount: { type: Number, default: 0 },
      revenue: { type: Number, default: 0 },
    },
    landingPageBlocks: [
      {
        id: String,
        type: String,
        order: Number,
        title: { bn: String, en: String },
        config: { type: Schema.Types.Mixed, default: {} },
      },
    ],
    seo: {
      metaTitle: { bn: String, en: String },
      metaDescription: { bn: String, en: String },
      ogImage: String,
    },
  },
  { timestamps: true }
);

export const Campaign = mongoose.model<ICampaign>('Campaign', CampaignSchema);

export interface IOffer extends Document {
  name: string;
  type:
    | 'percentage'
    | 'fixed'
    | 'bogo'
    | 'buy_x_get_y'
    | 'buy_more_save_more'
    | 'bundle'
    | 'combo'
    | 'category'
    | 'brand'
    | 'product'
    | 'min_order'
    | 'first_order'
    | 'returning_customer'
    | 'limited_time'
    | 'flash_sale'
    | 'free_delivery';
  priority: number;
  stackable: boolean;
  discountMode: 'percentage' | 'fixed';
  discountValue: number;
  buyQty?: number;
  getQty?: number;
  tiers: Array<{ minQty: number; discountPercent: number }>;
  minPurchase?: number;
  maxDiscount?: number;
  usageLimit?: number;
  usedCount: number;
  perCustomerLimit?: number;
  productIds: mongoose.Types.ObjectId[];
  categoryIds: mongoose.Types.ObjectId[];
  brandIds: mongoose.Types.ObjectId[];
  targetSegments: string[];
  requiresCoupon: boolean;
  startDate: Date;
  endDate: Date;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const OfferSchema = new Schema<IOffer>(
  {
    name: { type: String, required: true },
    type: { type: String, required: true, index: true },
    priority: { type: Number, default: 10 },
    stackable: { type: Boolean, default: false },
    discountMode: { type: String, enum: ['percentage', 'fixed'], default: 'percentage' },
    discountValue: { type: Number, default: 0 },
    buyQty: Number,
    getQty: Number,
    tiers: [{ minQty: Number, discountPercent: Number }],
    minPurchase: Number,
    maxDiscount: Number,
    usageLimit: Number,
    usedCount: { type: Number, default: 0 },
    perCustomerLimit: Number,
    productIds: [{ type: Schema.Types.ObjectId, ref: 'Product' }],
    categoryIds: [{ type: Schema.Types.ObjectId, ref: 'Category' }],
    brandIds: [{ type: Schema.Types.ObjectId, ref: 'Brand' }],
    targetSegments: [{ type: String }],
    requiresCoupon: { type: Boolean, default: false },
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true }
);

export const Offer = mongoose.model<IOffer>('Offer', OfferSchema);

export interface ICoupon extends Document {
  code: string;
  type: 'percentage' | 'fixed' | 'free_shipping' | 'first_order' | 'category' | 'product';
  discountValue: number;
  minPurchase?: number;
  maxDiscount?: number;
  categoryIds: mongoose.Types.ObjectId[];
  productIds: mongoose.Types.ObjectId[];
  targetSegments: string[];
  usageLimit?: number;
  usedCount: number;
  perCustomerLimit?: number;
  usageByCustomer: Map<string, number>;
  expiresAt: Date;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const CouponSchema = new Schema<ICoupon>(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    type: {
      type: String,
      enum: ['percentage', 'fixed', 'free_shipping', 'first_order', 'category', 'product'],
      required: true,
    },
    discountValue: { type: Number, default: 0, min: 0 },
    minPurchase: Number,
    maxDiscount: Number,
    categoryIds: [{ type: Schema.Types.ObjectId, ref: 'Category' }],
    productIds: [{ type: Schema.Types.ObjectId, ref: 'Product' }],
    targetSegments: [{ type: String }],
    usageLimit: Number,
    usedCount: { type: Number, default: 0 },
    perCustomerLimit: Number,
    usageByCustomer: { type: Map, of: Number, default: {} },
    expiresAt: { type: Date, required: true },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true }
);

export const Coupon = mongoose.model<ICoupon>('Coupon', CouponSchema);

export interface IFlashSale extends Document {
  title: { bn: string; en: string };
  slug: string;
  bannerUrl?: string;
  startTime: Date;
  endTime: Date;
  isActive: boolean;
  items: Array<{
    productId: mongoose.Types.ObjectId;
    specialPrice: number;
    stockLimit: number;
    soldCount: number;
    purchaseLimitPerCustomer: number;
  }>;
  createdAt: Date;
  updatedAt: Date;
}

const FlashSaleSchema = new Schema<IFlashSale>(
  {
    title: { bn: { type: String, required: true }, en: { type: String, required: true } },
    slug: { type: String, required: true, unique: true, lowercase: true },
    bannerUrl: String,
    startTime: { type: Date, required: true },
    endTime: { type: Date, required: true },
    isActive: { type: Boolean, default: true, index: true },
    items: [
      {
        productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
        specialPrice: { type: Number, required: true, min: 0 },
        stockLimit: { type: Number, required: true, min: 1 },
        soldCount: { type: Number, default: 0, min: 0 },
        purchaseLimitPerCustomer: { type: Number, default: 2, min: 1 },
      },
    ],
  },
  { timestamps: true }
);

export const FlashSale = mongoose.model<IFlashSale>('FlashSale', FlashSaleSchema);

export interface IComboBundle extends Document {
  name: { bn: string; en: string };
  slug: string;
  description?: { bn?: string; en?: string };
  imageUrl?: string;
  isCustomCombo: boolean;
  items: Array<{
    productId: mongoose.Types.ObjectId;
    quantity: number;
  }>;
  regularTotalPrice: number;
  comboPrice: number;
  stockLimit: number;
  soldCount: number;
  startDate?: Date;
  endDate?: Date;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const ComboBundleSchema = new Schema<IComboBundle>(
  {
    name: { bn: { type: String, required: true }, en: { type: String, required: true } },
    slug: { type: String, required: true, unique: true, lowercase: true },
    description: { bn: String, en: String },
    imageUrl: String,
    isCustomCombo: { type: Boolean, default: false },
    items: [
      {
        productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
        quantity: { type: Number, default: 1, min: 1 },
      },
    ],
    regularTotalPrice: { type: Number, required: true },
    comboPrice: { type: Number, required: true },
    stockLimit: { type: Number, default: 100 },
    soldCount: { type: Number, default: 0 },
    startDate: Date,
    endDate: Date,
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const ComboBundle = mongoose.model<IComboBundle>('ComboBundle', ComboBundleSchema);

export interface IFreeDeliveryRule extends Document {
  name: string;
  ruleType: 'product' | 'category' | 'min_order' | 'area' | 'campaign' | 'customer_group';
  productIds: mongoose.Types.ObjectId[];
  categoryIds: mongoose.Types.ObjectId[];
  minOrderAmount?: number;
  divisions: string[];
  districts: string[];
  upazilas: string[];
  campaignId?: mongoose.Types.ObjectId;
  customerSegments: string[];
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const FreeDeliveryRuleSchema = new Schema<IFreeDeliveryRule>(
  {
    name: { type: String, required: true },
    ruleType: {
      type: String,
      enum: ['product', 'category', 'min_order', 'area', 'campaign', 'customer_group'],
      required: true,
    },
    productIds: [{ type: Schema.Types.ObjectId, ref: 'Product' }],
    categoryIds: [{ type: Schema.Types.ObjectId, ref: 'Category' }],
    minOrderAmount: Number,
    divisions: [String],
    districts: [String],
    upazilas: [String],
    campaignId: { type: Schema.Types.ObjectId, ref: 'Campaign' },
    customerSegments: [String],
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const FreeDeliveryRule = mongoose.model<IFreeDeliveryRule>(
  'FreeDeliveryRule',
  FreeDeliveryRuleSchema
);

export interface IGiftCard extends Document {
  code: string;
  initialAmount: number;
  balanceAmount: number;
  assignedUserId?: mongoose.Types.ObjectId;
  expiresAt?: Date;
  isActive: boolean;
  createdAt: Date;
}

const GiftCardSchema = new Schema<IGiftCard>(
  {
    code: { type: String, required: true, unique: true, uppercase: true },
    initialAmount: { type: Number, required: true },
    balanceAmount: { type: Number, required: true },
    assignedUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    expiresAt: Date,
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const GiftCard = mongoose.model<IGiftCard>('GiftCard', GiftCardSchema);

export interface ILoyaltyLedger extends Document {
  userId: mongoose.Types.ObjectId;
  orderId?: mongoose.Types.ObjectId;
  pointsDelta: number;
  type: 'earn' | 'redeem' | 'adjust' | 'referral' | 'expire';
  description?: string;
  createdAt: Date;
  updatedAt: Date;
}

const LoyaltyLedgerSchema = new Schema<ILoyaltyLedger>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    orderId: { type: Schema.Types.ObjectId, ref: 'Order' },
    pointsDelta: { type: Number, required: true },
    type: {
      type: String,
      enum: ['earn', 'redeem', 'adjust', 'referral', 'expire'],
      required: true,
    },
    description: String,
  },
  { timestamps: true }
);

export const LoyaltyLedger = mongoose.model<ILoyaltyLedger>('LoyaltyLedger', LoyaltyLedgerSchema);
