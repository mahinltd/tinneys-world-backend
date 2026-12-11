import mongoose, { Schema, type Document } from 'mongoose';

export interface ICartItem {
  productId: mongoose.Types.ObjectId;
  variationId?: mongoose.Types.ObjectId;
  variationLabel?: string;
  quantity: number;
  customizations?: Array<{ key: string; label: string; value: string }>;
  addedAt: Date;
}

export interface ICart extends Document {
  userId?: mongoose.Types.ObjectId;
  sessionId?: string;
  items: ICartItem[];
  couponCode?: string;
  recoveryEmail?: string;
  recoveryMobile?: string;
  abandonedReminderSentAt?: Date;
  lastActivityAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const CartSchema = new Schema<ICart>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    sessionId: { type: String, index: true },
    items: [
      {
        productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
        variationId: { type: Schema.Types.ObjectId },
        variationLabel: { type: String },
        quantity: { type: Number, required: true, min: 1 },
        customizations: [{ key: String, label: String, value: String }],
        addedAt: { type: Date, default: Date.now },
      },
    ],
    couponCode: { type: String, uppercase: true, trim: true },
    recoveryEmail: { type: String, lowercase: true, trim: true },
    recoveryMobile: { type: String, trim: true },
    abandonedReminderSentAt: { type: Date },
    lastActivityAt: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true }
);

export const Cart = mongoose.model<ICart>('Cart', CartSchema);

export interface IWishlist extends Document {
  userId: mongoose.Types.ObjectId;
  name: string;
  shareToken: string;
  isPublic: boolean;
  productIds: mongoose.Types.ObjectId[];
  createdAt: Date;
  updatedAt: Date;
}

const WishlistSchema = new Schema<IWishlist>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    name: { type: String, default: 'My Wishlist', trim: true },
    shareToken: { type: String, unique: true, required: true },
    isPublic: { type: Boolean, default: false },
    productIds: [{ type: Schema.Types.ObjectId, ref: 'Product' }],
  },
  { timestamps: true }
);

export const Wishlist = mongoose.model<IWishlist>('Wishlist', WishlistSchema);

export interface IProductAlert extends Document {
  type: 'back_in_stock' | 'price_drop';
  productId: mongoose.Types.ObjectId;
  variationId?: mongoose.Types.ObjectId;
  userId?: mongoose.Types.ObjectId;
  email?: string;
  mobile?: string;
  targetPrice?: number;
  isNotified: boolean;
  notifiedAt?: Date;
  createdAt: Date;
}

const ProductAlertSchema = new Schema<IProductAlert>(
  {
    type: { type: String, enum: ['back_in_stock', 'price_drop'], required: true, index: true },
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true, index: true },
    variationId: { type: Schema.Types.ObjectId },
    userId: { type: Schema.Types.ObjectId, ref: 'User' },
    email: { type: String, lowercase: true, trim: true },
    mobile: { type: String, trim: true },
    targetPrice: { type: Number },
    isNotified: { type: Boolean, default: false, index: true },
    notifiedAt: { type: Date },
  },
  { timestamps: true }
);

export const ProductAlert = mongoose.model<IProductAlert>('ProductAlert', ProductAlertSchema);

export interface IRecentlyViewed extends Document {
  userId?: mongoose.Types.ObjectId;
  sessionId?: string;
  productIds: mongoose.Types.ObjectId[];
  updatedAt: Date;
}

const RecentlyViewedSchema = new Schema<IRecentlyViewed>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    sessionId: { type: String, index: true },
    productIds: [{ type: Schema.Types.ObjectId, ref: 'Product' }],
  },
  { timestamps: true }
);

export const RecentlyViewed = mongoose.model<IRecentlyViewed>('RecentlyViewed', RecentlyViewedSchema);
