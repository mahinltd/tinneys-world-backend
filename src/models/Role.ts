import mongoose, { Schema, type Document } from 'mongoose';

export interface IRole extends Document {
  slug: string;
  name: { bn: string; en: string };
  description?: string;
  permissions: string[];
  isSystem: boolean;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const RoleSchema = new Schema<IRole>(
  {
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: {
      bn: { type: String, required: true },
      en: { type: String, required: true },
    },
    description: { type: String },
    permissions: [{ type: String }],
    isSystem: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const Role = mongoose.model<IRole>('Role', RoleSchema);
