import mongoose, { Schema, type Document } from 'mongoose';

export interface ICourierConfig extends Document {
  provider: 'pathao' | 'steadfast' | 'redx' | 'paperfly' | 'ecourier' | 'custom';
  displayName: string;
  isEnabled: boolean;
  isDefault: boolean;
  baseUrl?: string;
  credentialsEncrypted: string; // AES-256-GCM JSON string
  serviceTypes: string[];
  defaultCodPercent: number;
  baseDeliveryCharge: number;
  webhookSecretEncrypted?: string;
  lastTestedAt?: Date;
  lastTestSuccess?: boolean;
  updatedAt: Date;
}

const CourierConfigSchema = new Schema<ICourierConfig>(
  {
    provider: {
      type: String,
      enum: ['pathao', 'steadfast', 'redx', 'paperfly', 'ecourier', 'custom'],
      required: true,
      unique: true,
    },
    displayName: { type: String, required: true },
    isEnabled: { type: Boolean, default: false },
    isDefault: { type: Boolean, default: false },
    baseUrl: String,
    credentialsEncrypted: { type: String, default: '' },
    serviceTypes: [{ type: String }],
    defaultCodPercent: { type: Number, default: 1 },
    baseDeliveryCharge: { type: Number, default: 60 },
    webhookSecretEncrypted: String,
    lastTestedAt: Date,
    lastTestSuccess: Boolean,
  },
  { timestamps: true }
);

export const CourierConfig = mongoose.model<ICourierConfig>('CourierConfig', CourierConfigSchema);

export interface ICourierShipment extends Document {
  orderId: mongoose.Types.ObjectId;
  orderNumber: string;
  provider: string;
  idempotencyKey: string;
  consignmentId: string;
  trackingNumber: string;
  serviceType?: string;
  codAmount: number;
  deliveryFee: number;
  bookingStatus: string;
  pickupStatus?: string;
  transitStatus?: string;
  deliveryStatus?: string;
  trackingHistory: Array<{
    status: string;
    message?: string;
    location?: string;
    timestamp: Date;
  }>;
  rawResponse?: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

const CourierShipmentSchema = new Schema<ICourierShipment>(
  {
    orderId: { type: Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
    orderNumber: { type: String, required: true, index: true },
    provider: { type: String, required: true },
    idempotencyKey: { type: String, required: true, unique: true },
    consignmentId: { type: String, required: true, index: true },
    trackingNumber: { type: String, required: true, index: true },
    serviceType: String,
    codAmount: { type: Number, default: 0 },
    deliveryFee: { type: Number, default: 0 },
    bookingStatus: { type: String, default: 'booked' },
    pickupStatus: String,
    transitStatus: String,
    deliveryStatus: String,
    trackingHistory: [
      {
        status: String,
        message: String,
        location: String,
        timestamp: { type: Date, default: Date.now },
      },
    ],
    rawResponse: { type: Schema.Types.Mixed },
  },
  { timestamps: true }
);

export const CourierShipment = mongoose.model<ICourierShipment>(
  'CourierShipment',
  CourierShipmentSchema
);

export interface IDeliveryChargeRule extends Document {
  name: string;
  division?: string;
  district?: string;
  upazila?: string;
  deliveryZone?: string;
  courierProvider?: string;
  parcelSize?: 'small' | 'medium' | 'large';
  baseCharge: number;
  extraChargePerKg: number;
  priority: number;
  isActive: boolean;
}

const DeliveryChargeRuleSchema = new Schema<IDeliveryChargeRule>(
  {
    name: { type: String, required: true },
    division: String,
    district: String,
    upazila: String,
    deliveryZone: String,
    courierProvider: String,
    parcelSize: { type: String, enum: ['small', 'medium', 'large'] },
    baseCharge: { type: Number, required: true, min: 0 },
    extraChargePerKg: { type: Number, default: 0, min: 0 },
    priority: { type: Number, default: 10 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const DeliveryChargeRule = mongoose.model<IDeliveryChargeRule>(
  'DeliveryChargeRule',
  DeliveryChargeRuleSchema
);
