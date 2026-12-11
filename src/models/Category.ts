import mongoose, { Schema, type Document } from 'mongoose';

export interface ICategoryAttributeTemplate {
  name: string;
  label: { bn: string; en: string };
  inputType: 'text' | 'select' | 'number' | 'boolean';
  unit?: string;
  options: string[];
  isRequired: boolean;
  isFilterable: boolean;
}

export interface ICategory extends Document {
  name: { bn: string; en: string };
  slug: string;
  description?: { bn?: string; en?: string };
  parentId?: mongoose.Types.ObjectId | null;
  ancestors: mongoose.Types.ObjectId[];
  level: number;
  imageUrl?: string;
  iconUrl?: string;
  isActive: boolean;
  displayOrder: number;
  isFeatured: boolean;
  attributeTemplates: ICategoryAttributeTemplate[];
  seo: {
    metaTitle?: { bn?: string; en?: string };
    metaDescription?: { bn?: string; en?: string };
    ogImage?: string;
    canonicalUrl?: string;
  };
  createdAt: Date;
  updatedAt: Date;
}

const CategorySchema = new Schema<ICategory>(
  {
    name: {
      bn: { type: String, required: true, trim: true },
      en: { type: String, required: true, trim: true },
    },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    description: {
      bn: { type: String },
      en: { type: String },
    },
    parentId: { type: Schema.Types.ObjectId, ref: 'Category', default: null, index: true },
    ancestors: [{ type: Schema.Types.ObjectId, ref: 'Category', index: true }],
    level: { type: Number, default: 0 },
    imageUrl: { type: String },
    iconUrl: { type: String },
    isActive: { type: Boolean, default: true, index: true },
    displayOrder: { type: Number, default: 0 },
    isFeatured: { type: Boolean, default: false, index: true },
    attributeTemplates: [
      {
        name: { type: String, required: true, trim: true },
        label: { bn: { type: String, required: true }, en: { type: String, required: true } },
        inputType: { type: String, enum: ['text', 'select', 'number', 'boolean'], default: 'text' },
        unit: String,
        options: [{ type: String }],
        isRequired: { type: Boolean, default: false },
        isFilterable: { type: Boolean, default: true },
      },
    ],
    seo: {
      metaTitle: { bn: String, en: String },
      metaDescription: { bn: String, en: String },
      ogImage: String,
      canonicalUrl: String,
    },
  },
  { timestamps: true }
);

export const Category = mongoose.model<ICategory>('Category', CategorySchema);
