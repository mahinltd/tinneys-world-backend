import mongoose, { Schema, type Document } from 'mongoose';

export const ORDER_STATUSES = [
  'new_order',
  'pending_verification',
  'confirmed',
  'processing',
  'ready_to_ship',
  'courier_assigned',
  'shipped',
  'in_transit',
  'delivered',
  'cancelled',
  'returned',
  'refunded',
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const VERIFICATION_STATES = [
  'pending_calls',
  'call_completed',
  'customer_not_reachable',
  'confirmed',
  'rejected',
  'follow_up_required',
] as const;

export type VerificationState = (typeof VERIFICATION_STATES)[number];

export interface IOrder extends Document {
  orderNumber: string;
  invoiceNumber: string;
  userId?: mongoose.Types.ObjectId;
  isGuest: boolean;
  guestSessionId?: string;
  customer: {
    name: string;
    mobile: string;
    email?: string;
  };
  shippingAddress: {
    division: string;
    district: string;
    upazila: string;
    unionOrWard?: string;
    postOffice?: string;
    villageOrArea?: string;
    houseOrRoad?: string;
    fullAddress: string;
    additionalInstructions?: string;
  };
  callPreference: {
    preferredWindow: 'morning' | 'noon' | 'afternoon' | 'evening' | 'night' | 'specific_time' | 'custom';
    preferredWindowLabelBn?: string;
    specificTime?: string;
    customNote?: string;
  };
  items: Array<{
    productId: mongoose.Types.ObjectId;
    variationId?: mongoose.Types.ObjectId;
    sku: string;
    name: { bn: string; en: string };
    variationLabel?: string;
    quantity: number;
    unitPrice: number;
    discountPrice?: number;
    costPrice: number;
    lineTotal: number;
    imageUrl?: string;
    flashSaleId?: mongoose.Types.ObjectId;
    comboId?: mongoose.Types.ObjectId;
    customizations?: Array<{ key: string; label: string; value: string }>;
    cancelledQty?: number;
  }>;
  pricing: {
    subtotal: number;
    itemDiscount: number;
    offerDiscount: number;
    appliedOffers: Array<{ id: string; name: string; amount: number }>;
    couponCode?: string;
    couponDiscount: number;
    taxAmount: number;
    deliveryCharge: number;
    freeDeliveryApplied: boolean;
    freeDeliveryReason?: string;
    loyaltyPointsUsed: number;
    loyaltyDiscount: number;
    giftCardCode?: string;
    giftCardDiscount: number;
    totalAmount: number;
    currency: string;
  };
  payment: {
    method: 'cod' | 'bkash' | 'nagad' | 'rocket' | 'sslcommerz' | 'aamarpay';
    status: 'pending' | 'paid' | 'partially_paid' | 'failed' | 'refunded';
    paidAmount: number;
    transactionId?: string;
  };
  status: OrderStatus;
  customStatusLabel?: string;
  priority: 'normal' | 'high' | 'urgent' | 'special';
  assignedStaffId?: mongoose.Types.ObjectId;
  internalStaffNotes: Array<{
    staffId: mongoose.Types.ObjectId;
    staffName?: string;
    note: string;
    createdAt: Date;
  }>;
  modificationHistory: Array<{
    modifiedBy: mongoose.Types.ObjectId;
    reason: string;
    changes: Record<string, unknown>;
    modifiedAt: Date;
  }>;
  splitShipments: Array<{
    shipmentId?: mongoose.Types.ObjectId;
    warehouseId?: mongoose.Types.ObjectId;
    provider: string;
    trackingNumber?: string;
    consignmentId?: string;
    items: Array<{ productId: mongoose.Types.ObjectId; sku: string; quantity: number }>;
    status: string;
    createdAt: Date;
  }>;
  deliveryAttempts: Array<{
    attemptNumber: number;
    attemptedAt: Date;
    outcome: 'delivered' | 'customer_unavailable' | 'wrong_address' | 'rescheduled' | 'refused';
    note?: string;
    courierStaffName?: string;
    loggedBy?: mongoose.Types.ObjectId;
  }>;
  estimatedDelivery?: {
    zone: string;
    minDays: number;
    maxDays: number;
    estimatedStartDate: string;
    estimatedEndDate: string;
  };
  utm?: {
    source?: string;
    medium?: string;
    campaign?: string;
    referrer?: string;
  };
  statusHistory: Array<{
    status: OrderStatus;
    note?: string;
    changedBy?: mongoose.Types.ObjectId;
    changedAt: Date;
  }>;
  manualVerification: {
    state: VerificationState;
    assignedStaffId?: mongoose.Types.ObjectId;
    staffNotes?: string;
    callAttempts: Array<{
      attemptedAt: Date;
      staffId: mongoose.Types.ObjectId;
      outcome: VerificationState;
      note?: string;
    }>;
    verifiedAt?: Date;
    verifiedBy?: mongoose.Types.ObjectId;
  };
  riskAssessment: {
    score: number;
    level: 'low' | 'medium' | 'high';
    requiresManualReview: boolean;
    reasons: string[];
    ipAddress?: string;
    userAgent?: string;
    deviceFingerprint?: string;
  };
  courier: {
    provider?: string;
    consignmentId?: string;
    trackingNumber?: string;
    bookingStatus?: string;
    shipmentId?: mongoose.Types.ObjectId;
  };
  cancellation?: {
    cancelledBy: 'customer' | 'admin' | 'system';
    actorId?: mongoose.Types.ObjectId;
    reason: string;
    cancelledAt: Date;
    stockRestored: boolean;
  };
  warehouseId?: mongoose.Types.ObjectId;
  branchId?: mongoose.Types.ObjectId;
  vendorId?: mongoose.Types.ObjectId;
  idempotencyKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

const OrderSchema = new Schema<IOrder>(
  {
    orderNumber: { type: String, required: true, unique: true, index: true },
    invoiceNumber: { type: String, required: true, unique: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    isGuest: { type: Boolean, default: true },
    guestSessionId: { type: String, index: true },
    customer: {
      name: { type: String, required: true, trim: true },
      mobile: { type: String, required: true, trim: true, index: true },
      email: { type: String, lowercase: true, trim: true },
    },
    shippingAddress: {
      division: { type: String, required: true, trim: true },
      district: { type: String, required: true, trim: true },
      upazila: { type: String, required: true, trim: true },
      unionOrWard: { type: String, trim: true },
      postOffice: { type: String, trim: true },
      villageOrArea: { type: String, trim: true },
      houseOrRoad: { type: String, trim: true },
      fullAddress: { type: String, required: true, trim: true },
      additionalInstructions: { type: String, trim: true },
    },
    callPreference: {
      preferredWindow: {
        type: String,
        enum: ['morning', 'noon', 'afternoon', 'evening', 'night', 'specific_time', 'custom'],
        default: 'morning',
      },
      preferredWindowLabelBn: { type: String },
      specificTime: { type: String },
      customNote: { type: String },
    },
    items: [
      {
        productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
        variationId: { type: Schema.Types.ObjectId },
        sku: { type: String, required: true },
        name: { bn: String, en: String },
        variationLabel: String,
        quantity: { type: Number, required: true, min: 1 },
        unitPrice: { type: Number, required: true },
        discountPrice: Number,
        costPrice: { type: Number, default: 0 },
        lineTotal: { type: Number, required: true },
        imageUrl: String,
        flashSaleId: Schema.Types.ObjectId,
        comboId: Schema.Types.ObjectId,
        customizations: [{ key: String, label: String, value: String }],
        cancelledQty: { type: Number, default: 0 },
      },
    ],
    pricing: {
      subtotal: { type: Number, required: true },
      itemDiscount: { type: Number, default: 0 },
      offerDiscount: { type: Number, default: 0 },
      appliedOffers: [{ id: String, name: String, amount: Number }],
      couponCode: String,
      couponDiscount: { type: Number, default: 0 },
      taxAmount: { type: Number, default: 0 },
      deliveryCharge: { type: Number, default: 0 },
      freeDeliveryApplied: { type: Boolean, default: false },
      freeDeliveryReason: String,
      loyaltyPointsUsed: { type: Number, default: 0 },
      loyaltyDiscount: { type: Number, default: 0 },
      giftCardCode: String,
      giftCardDiscount: { type: Number, default: 0 },
      totalAmount: { type: Number, required: true },
      currency: { type: String, default: 'BDT' },
    },
    payment: {
      method: {
        type: String,
        enum: ['cod', 'bkash', 'nagad', 'rocket', 'sslcommerz', 'aamarpay'],
        default: 'cod',
      },
      status: {
        type: String,
        enum: ['pending', 'paid', 'partially_paid', 'failed', 'refunded'],
        default: 'pending',
        index: true,
      },
      paidAmount: { type: Number, default: 0 },
      transactionId: String,
    },
    status: {
      type: String,
      enum: ORDER_STATUSES,
      default: 'new_order',
      index: true,
    },
    customStatusLabel: { type: String, trim: true },
    priority: {
      type: String,
      enum: ['normal', 'high', 'urgent', 'special'],
      default: 'normal',
      index: true,
    },
    assignedStaffId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    internalStaffNotes: [
      {
        staffId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        staffName: String,
        note: { type: String, required: true },
        createdAt: { type: Date, default: Date.now },
      },
    ],
    modificationHistory: [
      {
        modifiedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        reason: String,
        changes: { type: Schema.Types.Mixed },
        modifiedAt: { type: Date, default: Date.now },
      },
    ],
    splitShipments: [
      {
        shipmentId: { type: Schema.Types.ObjectId, ref: 'CourierShipment' },
        warehouseId: { type: Schema.Types.ObjectId, ref: 'Warehouse' },
        provider: String,
        trackingNumber: String,
        consignmentId: String,
        items: [{ productId: Schema.Types.ObjectId, sku: String, quantity: Number }],
        status: String,
        createdAt: { type: Date, default: Date.now },
      },
    ],
    deliveryAttempts: [
      {
        attemptNumber: Number,
        attemptedAt: { type: Date, default: Date.now },
        outcome: {
          type: String,
          enum: ['delivered', 'customer_unavailable', 'wrong_address', 'rescheduled', 'refused'],
        },
        note: String,
        courierStaffName: String,
        loggedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      },
    ],
    estimatedDelivery: {
      zone: String,
      minDays: Number,
      maxDays: Number,
      estimatedStartDate: String,
      estimatedEndDate: String,
    },
    utm: {
      source: { type: String, index: true },
      medium: String,
      campaign: String,
      referrer: String,
    },
    statusHistory: [
      {
        status: { type: String, enum: ORDER_STATUSES, required: true },
        note: String,
        changedBy: { type: Schema.Types.ObjectId, ref: 'User' },
        changedAt: { type: Date, default: Date.now },
      },
    ],
    manualVerification: {
      state: {
        type: String,
        enum: VERIFICATION_STATES,
        default: 'pending_calls',
        index: true,
      },
      assignedStaffId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
      staffNotes: String,
      callAttempts: [
        {
          attemptedAt: { type: Date, default: Date.now },
          staffId: { type: Schema.Types.ObjectId, ref: 'User' },
          outcome: { type: String, enum: VERIFICATION_STATES },
          note: String,
        },
      ],
      verifiedAt: Date,
      verifiedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    },
    riskAssessment: {
      score: { type: Number, default: 0 },
      level: { type: String, enum: ['low', 'medium', 'high'], default: 'low' },
      requiresManualReview: { type: Boolean, default: false },
      reasons: [{ type: String }],
      ipAddress: String,
      userAgent: String,
      deviceFingerprint: String,
    },
    courier: {
      provider: String,
      consignmentId: String,
      trackingNumber: String,
      bookingStatus: String,
      shipmentId: { type: Schema.Types.ObjectId, ref: 'CourierShipment' },
    },
    cancellation: {
      cancelledBy: { type: String, enum: ['customer', 'admin', 'system'] },
      actorId: { type: Schema.Types.ObjectId, ref: 'User' },
      reason: String,
      cancelledAt: Date,
      stockRestored: { type: Boolean, default: false },
    },
    warehouseId: { type: Schema.Types.ObjectId, ref: 'Warehouse' },
    branchId: { type: Schema.Types.ObjectId, index: true },
    vendorId: { type: Schema.Types.ObjectId, index: true },
    idempotencyKey: { type: String, sparse: true, unique: true },
  },
  { timestamps: true }
);

OrderSchema.index({ createdAt: -1 });
OrderSchema.index({ 'customer.mobile': 1, createdAt: -1 });

export const Order = mongoose.model<IOrder>('Order', OrderSchema);

export interface IReturnRequest extends Document {
  requestNumber: string;
  orderId: mongoose.Types.ObjectId;
  orderNumber: string;
  userId?: mongoose.Types.ObjectId;
  customerMobile: string;
  type: 'return' | 'refund' | 'exchange';
  reason: string;
  productCondition: 'unopened' | 'used' | 'damaged' | 'defective' | 'wrong_item';
  items: Array<{
    productId: mongoose.Types.ObjectId;
    sku: string;
    quantity: number;
    exchangeVariationId?: mongoose.Types.ObjectId;
  }>;
  evidenceImages: string[];
  status: 'requested' | 'under_review' | 'approved' | 'rejected' | 'pickup_scheduled' | 'received' | 'refunded' | 'exchanged';
  refundAmount: number;
  refundMethod?: string;
  refundStatus: 'none' | 'pending' | 'processed' | 'failed';
  returnTrackingNumber?: string;
  reviewedBy?: mongoose.Types.ObjectId;
  staffNote?: string;
  createdAt: Date;
  updatedAt: Date;
}

const ReturnRequestSchema = new Schema<IReturnRequest>(
  {
    requestNumber: { type: String, required: true, unique: true },
    orderId: { type: Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
    orderNumber: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    customerMobile: { type: String, required: true },
    type: { type: String, enum: ['return', 'refund', 'exchange'], required: true },
    reason: { type: String, required: true },
    productCondition: {
      type: String,
      enum: ['unopened', 'used', 'damaged', 'defective', 'wrong_item'],
      required: true,
    },
    items: [
      {
        productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
        sku: String,
        quantity: { type: Number, required: true, min: 1 },
        exchangeVariationId: Schema.Types.ObjectId,
      },
    ],
    evidenceImages: [{ type: String }],
    status: {
      type: String,
      enum: ['requested', 'under_review', 'approved', 'rejected', 'pickup_scheduled', 'received', 'refunded', 'exchanged'],
      default: 'requested',
      index: true,
    },
    refundAmount: { type: Number, default: 0 },
    refundMethod: String,
    refundStatus: { type: String, enum: ['none', 'pending', 'processed', 'failed'], default: 'none' },
    returnTrackingNumber: String,
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    staffNote: String,
  },
  { timestamps: true }
);

export const ReturnRequest = mongoose.model<IReturnRequest>('ReturnRequest', ReturnRequestSchema);
