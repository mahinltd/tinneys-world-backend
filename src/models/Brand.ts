import mongoose, { Schema, type Document } from 'mongoose';

export interface IBrand extends Document {
  name: { bn: string; en: string };
  slug: string;
  description?: { bn?: string; en?: string };
  logoUrl?: string;
  bannerUrl?: string;
  isActive: boolean;
  isFeatured: boolean;
  displayOrder: number;
  seo: {
    metaTitle?: { bn?: string; en?: string };
    metaDescription?: { bn?: string; en?: string };
    ogImage?: string;
  };
  createdAt: Date;
  updatedAt: Date;
}

const BrandSchema = new Schema<IBrand>(
  {
    name: {
      bn: { type: String, required: true, trim: true },
      en: { type: String, required: true, trim: true },
    },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    description: { bn: String, en: String },
    logoUrl: { type: String },
    bannerUrl: { type: String },
    isActive: { type: Boolean, default: true, index: true },
    isFeatured: { type: Boolean, default: false, index: true },
    displayOrder: { type: Number, default: 0 },
    seo: {
      metaTitle: { bn: String, en: String },
      metaDescription: { bn: String, en: String },
      ogImage: String,
    },
  },
  { timestamps: true }
);

export const Brand = mongoose.model<IBrand>('Brand', BrandSchema);
