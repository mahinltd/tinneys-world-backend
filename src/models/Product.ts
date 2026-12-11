import mongoose, { Schema, type Document } from 'mongoose';

export const PRODUCT_LABELS = [
  'new_arrival',
  'best_seller',
  'trending',
  'featured',
  'limited_stock',
  'hot_deal',
  'special_offer',
  'recommended',
  'exclusive',
] as const;

export interface IProductVariation {
  _id?: mongoose.Types.ObjectId;
  sku: string;
  barcode?: string;
  attributes: Record<string, string>; // e.g., { color: 'Black', size: 'XL' }
  regularPrice: number;
  discountPrice?: number;
  costPrice?: number;
  stock: number;
  reservedStock: number;
  imageUrl?: string;
  weightKg?: number;
  isActive: boolean;
}

export interface IProductVideo {
  platform: 'youtube' | 'facebook' | 'tiktok' | 'instagram' | 'vimeo' | 'direct';
  originalUrl: string;
  embedUrl: string;
  videoId?: string;
  title?: string;
  thumbnailUrl?: string;
}

export interface IProduct extends Document {
  name: { bn: string; en: string };
  slug: string;
  sku: string;
  barcode?: string;
  productType: 'simple' | 'variable' | 'digital' | 'combo' | 'kit';
  kitItems: Array<{
    productId: mongoose.Types.ObjectId;
    variationId?: mongoose.Types.ObjectId;
    quantity: number;
    isOptional?: boolean;
  }>;
  customizationFields: Array<{
    key: string;
    label: { bn: string; en: string };
    fieldType: 'text' | 'textarea' | 'color' | 'measurement' | 'select';
    options?: string[];
    required: boolean;
    maxLength?: number;
    extraPrice?: number;
  }>;
  warranty?: {
    enabled: boolean;
    durationMonths: number;
    type: 'brand' | 'seller' | 'manufacturer' | 'none';
    terms?: { bn?: string; en?: string };
  };
  documents: Array<{
    title: { bn: string; en: string };
    docType: 'manual' | 'spec_sheet' | 'warranty' | 'certificate' | 'other';
    url: string;
    publicId?: string;
    provider?: 'cloudinary' | 'r2';
  }>;
  availabilityConfig?: {
    status: 'in_stock' | 'preorder' | 'temporarily_stopped';
    allowPreorder: boolean;
    preorderReleaseDate?: Date;
    preorderDepositPercent?: number;
    allowedDivisions: string[];
    blockedDivisions: string[];
    temporaryStopReason?: { bn?: string; en?: string };
  };
  replacementProductIds: mongoose.Types.ObjectId[];
  publishAt?: Date;
  unpublishAt?: Date;
  categoryId: mongoose.Types.ObjectId;
  subcategoryIds: mongoose.Types.ObjectId[];
  brandId?: mongoose.Types.ObjectId;
  shortDescription?: { bn?: string; en?: string };
  description?: { bn?: string; en?: string };
  specifications: Array<{
    key: { bn: string; en: string };
    value: { bn: string; en: string };
  }>;
  regularPrice: number;
  discountPrice?: number;
  discountPercent: number;
  costPrice: number;
  taxPercent?: number;
  stock: number;
  reservedStock: number;
  lowStockThreshold: number;
  weightKg: number;
  dimensions?: { lengthCm?: number; widthCm?: number; heightCm?: number };
  images: Array<{
    url: string;
    publicId?: string;
    provider?: 'cloudinary' | 'r2';
    altText?: { bn?: string; en?: string };
    isPrimary?: boolean;
  }>;
  videos: IProductVideo[];
  attributes: Array<{ name: string; values: string[] }>;
  variations: IProductVariation[];
  labels: string[];
  visibility: 'public' | 'hidden' | 'draft';
  isActive: boolean;
  displayPosition: number;
  merchandisingPriority: number;
  freeDelivery: boolean;
  deliveryInfo?: { bn?: string; en?: string };
  returnPolicy?: { bn?: string; en?: string };
  relatedProductIds: mongoose.Types.ObjectId[];
  frequentlyBoughtTogetherIds: mongoose.Types.ObjectId[];
  tags: string[];
  ratingAverage: number;
  ratingCount: number;
  soldCount: number;
  viewCount: number;
  seo: {
    metaTitle?: { bn?: string; en?: string };
    metaDescription?: { bn?: string; en?: string };
    ogImage?: string;
    canonicalUrl?: string;
  };
  vendorId?: mongoose.Types.ObjectId;
  branchId?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const ProductSchema = new Schema<IProduct>(
  {
    name: {
      bn: { type: String, required: true, trim: true },
      en: { type: String, required: true, trim: true },
    },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    sku: { type: String, required: true, unique: true, trim: true },
    barcode: { type: String, trim: true, index: true },
    productType: {
      type: String,
      enum: ['simple', 'variable', 'digital', 'combo', 'kit'],
      default: 'simple',
    },
    kitItems: [
      {
        productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
        variationId: Schema.Types.ObjectId,
        quantity: { type: Number, default: 1, min: 1 },
        isOptional: { type: Boolean, default: false },
      },
    ],
    customizationFields: [
      {
        key: { type: String, required: true, trim: true },
        label: { bn: { type: String, required: true }, en: { type: String, required: true } },
        fieldType: {
          type: String,
          enum: ['text', 'textarea', 'color', 'measurement', 'select'],
          default: 'text',
        },
        options: [String],
        required: { type: Boolean, default: false },
        maxLength: Number,
        extraPrice: { type: Number, default: 0 },
      },
    ],
    warranty: {
      enabled: { type: Boolean, default: false },
      durationMonths: { type: Number, default: 0, min: 0 },
      type: { type: String, enum: ['brand', 'seller', 'manufacturer', 'none'], default: 'none' },
      terms: { bn: String, en: String },
    },
    documents: [
      {
        title: { bn: { type: String, required: true }, en: { type: String, required: true } },
        docType: {
          type: String,
          enum: ['manual', 'spec_sheet', 'warranty', 'certificate', 'other'],
          default: 'manual',
        },
        url: { type: String, required: true },
        publicId: String,
        provider: { type: String, enum: ['cloudinary', 'r2'] },
      },
    ],
    availabilityConfig: {
      status: {
        type: String,
        enum: ['in_stock', 'preorder', 'temporarily_stopped'],
        default: 'in_stock',
      },
      allowPreorder: { type: Boolean, default: false },
      preorderReleaseDate: Date,
      preorderDepositPercent: Number,
      allowedDivisions: [String],
      blockedDivisions: [String],
      temporaryStopReason: { bn: String, en: String },
    },
    replacementProductIds: [{ type: Schema.Types.ObjectId, ref: 'Product' }],
    publishAt: Date,
    unpublishAt: Date,
    categoryId: { type: Schema.Types.ObjectId, ref: 'Category', required: true, index: true },
    subcategoryIds: [{ type: Schema.Types.ObjectId, ref: 'Category', index: true }],
    brandId: { type: Schema.Types.ObjectId, ref: 'Brand', index: true },
    shortDescription: { bn: String, en: String },
    description: { bn: String, en: String },
    specifications: [
      {
        key: { bn: String, en: String },
        value: { bn: String, en: String },
      },
    ],
    regularPrice: { type: Number, required: true, min: 0 },
    discountPrice: { type: Number, min: 0 },
    discountPercent: { type: Number, default: 0, min: 0, max: 100 },
    costPrice: { type: Number, default: 0, min: 0 },
    taxPercent: { type: Number, min: 0, max: 100 },
    stock: { type: Number, default: 0, min: 0 },
    reservedStock: { type: Number, default: 0, min: 0 },
    lowStockThreshold: { type: Number, default: 5, min: 0 },
    weightKg: { type: Number, default: 0.5, min: 0 },
    dimensions: {
      lengthCm: Number,
      widthCm: Number,
      heightCm: Number,
    },
    images: [
      {
        url: { type: String, required: true },
        publicId: String,
        provider: { type: String, enum: ['cloudinary', 'r2'] },
        altText: { bn: String, en: String },
        isPrimary: { type: Boolean, default: false },
      },
    ],
    videos: [
      {
        platform: {
          type: String,
          enum: ['youtube', 'facebook', 'tiktok', 'instagram', 'vimeo', 'direct'],
          required: true,
        },
        originalUrl: { type: String, required: true },
        embedUrl: { type: String, required: true },
        videoId: String,
        title: String,
        thumbnailUrl: String,
      },
    ],
    attributes: [
      {
        name: { type: String, required: true },
        values: [{ type: String }],
      },
    ],
    variations: [
      {
        sku: { type: String, required: true },
        barcode: String,
        attributes: { type: Map, of: String },
        regularPrice: { type: Number, required: true, min: 0 },
        discountPrice: { type: Number, min: 0 },
        costPrice: { type: Number, default: 0, min: 0 },
        stock: { type: Number, default: 0, min: 0 },
        reservedStock: { type: Number, default: 0, min: 0 },
        imageUrl: String,
        weightKg: Number,
        isActive: { type: Boolean, default: true },
      },
    ],
    labels: [{ type: String, enum: PRODUCT_LABELS, index: true }],
    visibility: { type: String, enum: ['public', 'hidden', 'draft'], default: 'public', index: true },
    isActive: { type: Boolean, default: true, index: true },
    displayPosition: { type: Number, default: 0 },
    merchandisingPriority: { type: Number, default: 0 },
    freeDelivery: { type: Boolean, default: false, index: true },
    deliveryInfo: { bn: String, en: String },
    returnPolicy: { bn: String, en: String },
    relatedProductIds: [{ type: Schema.Types.ObjectId, ref: 'Product' }],
    frequentlyBoughtTogetherIds: [{ type: Schema.Types.ObjectId, ref: 'Product' }],
    tags: [{ type: String, index: true }],
    ratingAverage: { type: Number, default: 0, min: 0, max: 5 },
    ratingCount: { type: Number, default: 0, min: 0 },
    soldCount: { type: Number, default: 0, index: true },
    viewCount: { type: Number, default: 0 },
    seo: {
      metaTitle: { bn: String, en: String },
      metaDescription: { bn: String, en: String },
      ogImage: String,
      canonicalUrl: String,
    },
    vendorId: { type: Schema.Types.ObjectId, index: true },
    branchId: { type: Schema.Types.ObjectId, index: true },
  },
  { timestamps: true }
);

ProductSchema.index({
  'name.bn': 'text',
  'name.en': 'text',
  sku: 'text',
  tags: 'text',
});
ProductSchema.index({ regularPrice: 1, discountPrice: 1 });
ProductSchema.index({ isActive: 1, visibility: 1, merchandisingPriority: -1 });

export const Product = mongoose.model<IProduct>('Product', ProductSchema);
