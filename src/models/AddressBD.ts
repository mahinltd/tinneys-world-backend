import mongoose, { Schema, type Document } from 'mongoose';

export interface IAddressLocation extends Document {
  level: 'division' | 'district' | 'upazila' | 'union_ward' | 'post_office' | 'village_area';
  name: { bn: string; en: string };
  code: string;
  parentId?: mongoose.Types.ObjectId | null;
  postalCode?: string;
  deliveryZone?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const AddressLocationSchema = new Schema<IAddressLocation>(
  {
    level: {
      type: String,
      enum: ['division', 'district', 'upazila', 'union_ward', 'post_office', 'village_area'],
      required: true,
      index: true,
    },
    name: {
      bn: { type: String, required: true, trim: true },
      en: { type: String, required: true, trim: true },
    },
    code: { type: String, required: true, unique: true, trim: true },
    parentId: { type: Schema.Types.ObjectId, ref: 'AddressLocation', default: null, index: true },
    postalCode: { type: String, trim: true },
    deliveryZone: { type: String, trim: true },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true }
);

AddressLocationSchema.index({ level: 1, parentId: 1, isActive: 1 });

export const AddressLocation = mongoose.model<IAddressLocation>(
  'AddressLocation',
  AddressLocationSchema
);
