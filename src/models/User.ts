import mongoose, { Schema, type Document } from 'mongoose';
import { ALL_ROLES, type UserRole } from '../config/roles';

export interface ISavedAddress {
  _id?: mongoose.Types.ObjectId;
  label: 'home' | 'office' | 'other';
  isDefault: boolean;
  recipientName: string;
  mobile: string;
  division: string;
  district: string;
  upazila: string;
  unionOrWard?: string;
  postOffice?: string;
  villageOrArea?: string;
  houseOrRoad?: string;
  fullAddress: string;
}

export interface IUser extends Document {
  name: string;
  email?: string;
  mobile?: string;
  passwordHash?: string;
  authProvider: 'local' | 'google';
  googleId?: string;
  avatarUrl?: string;
  role: UserRole;
  permissions: string[];
  isProtectedSuperAdmin: boolean;
  isActive: boolean;
  isDeleted: boolean;
  preferredLanguage: 'bn' | 'en';
  savedAddresses: ISavedAddress[];
  fcmTokens: string[];
  loyaltyPoints: number;
  membershipLevel: 'bronze' | 'silver' | 'gold' | 'platinum';
  referralCode: string;
  referredBy?: mongoose.Types.ObjectId;
  segment: 'new' | 'returning' | 'regular' | 'high_value' | 'inactive' | 'frequent_buyer';
  orderStats: {
    totalOrders: number;
    deliveredOrders: number;
    failedDeliveries: number;
    totalSpent: number;
    lastOrderAt?: Date;
  };
  privacyConsent: {
    privacyPolicyAccepted: boolean;
    cookieConsentAccepted: boolean;
    marketingOptIn: boolean;
    consentedAt?: Date;
  };
  deletionRequestedAt?: Date;
  mfaEnabled: boolean;
  mfaSecretEncrypted?: string;
  allowedAdminIps: string[];
  branchId?: mongoose.Types.ObjectId;
  vendorId?: mongoose.Types.ObjectId;
  lastLoginAt?: Date;
  lastLoginIp?: string;
  failedLoginAttempts: number;
  lockUntil?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const SavedAddressSchema = new Schema<ISavedAddress>(
  {
    label: { type: String, enum: ['home', 'office', 'other'], default: 'home' },
    isDefault: { type: Boolean, default: false },
    recipientName: { type: String, required: true, trim: true },
    mobile: { type: String, required: true, trim: true },
    division: { type: String, required: true, trim: true },
    district: { type: String, required: true, trim: true },
    upazila: { type: String, required: true, trim: true },
    unionOrWard: { type: String, trim: true },
    postOffice: { type: String, trim: true },
    villageOrArea: { type: String, trim: true },
    houseOrRoad: { type: String, trim: true },
    fullAddress: { type: String, required: true, trim: true },
  },
  { _id: true }
);

const UserSchema = new Schema<IUser>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, lowercase: true, trim: true, sparse: true, unique: true },
    mobile: { type: String, trim: true, sparse: true, unique: true },
    passwordHash: { type: String, select: false },
    authProvider: { type: String, enum: ['local', 'google'], default: 'local' },
    googleId: { type: String, sparse: true, unique: true },
    avatarUrl: { type: String },
    role: { type: String, enum: ALL_ROLES, default: 'customer', index: true },
    permissions: [{ type: String }],
    isProtectedSuperAdmin: { type: Boolean, default: false, index: true },
    isActive: { type: Boolean, default: true, index: true },
    isDeleted: { type: Boolean, default: false },
    preferredLanguage: { type: String, enum: ['bn', 'en'], default: 'bn' },
    savedAddresses: [SavedAddressSchema],
    fcmTokens: [{ type: String }],
    loyaltyPoints: { type: Number, default: 0, min: 0 },
    membershipLevel: {
      type: String,
      enum: ['bronze', 'silver', 'gold', 'platinum'],
      default: 'bronze',
    },
    referralCode: { type: String, unique: true, sparse: true },
    referredBy: { type: Schema.Types.ObjectId, ref: 'User' },
    segment: {
      type: String,
      enum: ['new', 'returning', 'regular', 'high_value', 'inactive', 'frequent_buyer'],
      default: 'new',
      index: true,
    },
    orderStats: {
      totalOrders: { type: Number, default: 0 },
      deliveredOrders: { type: Number, default: 0 },
      failedDeliveries: { type: Number, default: 0 },
      totalSpent: { type: Number, default: 0 },
      lastOrderAt: { type: Date },
    },
    privacyConsent: {
      privacyPolicyAccepted: { type: Boolean, default: false },
      cookieConsentAccepted: { type: Boolean, default: false },
      marketingOptIn: { type: Boolean, default: false },
      consentedAt: { type: Date },
    },
    deletionRequestedAt: { type: Date },
    mfaEnabled: { type: Boolean, default: false },
    mfaSecretEncrypted: { type: String, select: false },
    allowedAdminIps: [{ type: String }],
    branchId: { type: Schema.Types.ObjectId, index: true },
    vendorId: { type: Schema.Types.ObjectId, index: true },
    lastLoginAt: { type: Date },
    lastLoginIp: { type: String },
    failedLoginAttempts: { type: Number, default: 0 },
    lockUntil: { type: Date },
  },
  { timestamps: true }
);

// Database-level Super Admin Protection (Section 63)
UserSchema.pre(['deleteOne', 'findOneAndDelete'], async function () {
  const filter = this.getFilter();
  const target = await this.model.findOne(filter).select('isProtectedSuperAdmin role').lean<{
    isProtectedSuperAdmin?: boolean;
    role?: string;
  }>();
  if (target && (target.isProtectedSuperAdmin || target.role === 'super_admin')) {
    throw new Error('SUPER_ADMIN_PROTECTED: Super Admin cannot be deleted from database');
  }
});

UserSchema.pre('deleteMany', async function () {
  const filter = this.getFilter();
  const protectedExists = await this.model
    .exists({ ...filter, $or: [{ isProtectedSuperAdmin: true }, { role: 'super_admin' }] });
  if (protectedExists) {
    throw new Error('SUPER_ADMIN_PROTECTED: Bulk delete cannot remove Super Admin');
  }
});

UserSchema.index({ createdAt: -1 });

export const User = mongoose.model<IUser>('User', UserSchema);
