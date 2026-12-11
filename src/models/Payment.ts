import mongoose, { Schema, type Document } from 'mongoose';

export interface IPaymentConfig extends Document {
  provider: 'cod' | 'bkash' | 'nagad' | 'rocket' | 'sslcommerz' | 'aamarpay';
  displayName: { bn: string; en: string };
  isEnabled: boolean;
  mode: 'sandbox' | 'live';
  credentialsEncrypted: string;
  updatedAt: Date;
}

const PaymentConfigSchema = new Schema<IPaymentConfig>(
  {
    provider: {
      type: String,
      enum: ['cod', 'bkash', 'nagad', 'rocket', 'sslcommerz', 'aamarpay'],
      required: true,
      unique: true,
    },
    displayName: { bn: String, en: String },
    isEnabled: { type: Boolean, default: false },
    mode: { type: String, enum: ['sandbox', 'live'], default: 'sandbox' },
    credentialsEncrypted: { type: String, default: '' },
  },
  { timestamps: true }
);

export const PaymentConfig = mongoose.model<IPaymentConfig>('PaymentConfig', PaymentConfigSchema);

export interface IPaymentTransaction extends Document {
  orderId: mongoose.Types.ObjectId;
  orderNumber: string;
  provider: 'cod' | 'bkash' | 'nagad' | 'rocket' | 'sslcommerz' | 'aamarpay';
  transactionId: string;
  gatewayTransactionId?: string;
  amount: number;
  currency: string;
  status: 'initiated' | 'pending' | 'completed' | 'failed' | 'refunded' | 'cancelled';
  signatureVerified: boolean;
  refundAmount: number;
  refundReason?: string;
  rawCallbackPayload?: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

const PaymentTransactionSchema = new Schema<IPaymentTransaction>(
  {
    orderId: { type: Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
    orderNumber: { type: String, required: true, index: true },
    provider: {
      type: String,
      enum: ['cod', 'bkash', 'nagad', 'rocket', 'sslcommerz', 'aamarpay'],
      required: true,
    },
    transactionId: { type: String, required: true, unique: true },
    gatewayTransactionId: { type: String, index: true },
    amount: { type: Number, required: true },
    currency: { type: String, default: 'BDT' },
    status: {
      type: String,
      enum: ['initiated', 'pending', 'completed', 'failed', 'refunded', 'cancelled'],
      default: 'initiated',
      index: true,
    },
    signatureVerified: { type: Boolean, default: false },
    refundAmount: { type: Number, default: 0 },
    refundReason: String,
    rawCallbackPayload: Schema.Types.Mixed,
  },
  { timestamps: true }
);

export const PaymentTransaction = mongoose.model<IPaymentTransaction>(
  'PaymentTransaction',
  PaymentTransactionSchema
);

export interface ICodSettlement extends Document {
  courierProvider: string;
  settlementBatchNo: string;
  orderIds: mongoose.Types.ObjectId[];
  grossCodCollected: number;
  deliveryChargeDeducted: number;
  returnChargeDeducted: number;
  netReceivable: number;
  status: 'pending' | 'reconciled' | 'received';
  settledAt?: Date;
  recordedBy?: mongoose.Types.ObjectId;
  notes?: string;
  createdAt: Date;
}

const CodSettlementSchema = new Schema<ICodSettlement>(
  {
    courierProvider: { type: String, required: true },
    settlementBatchNo: { type: String, required: true, unique: true },
    orderIds: [{ type: Schema.Types.ObjectId, ref: 'Order' }],
    grossCodCollected: { type: Number, required: true },
    deliveryChargeDeducted: { type: Number, default: 0 },
    returnChargeDeducted: { type: Number, default: 0 },
    netReceivable: { type: Number, required: true },
    status: { type: String, enum: ['pending', 'reconciled', 'received'], default: 'pending' },
    settledAt: Date,
    recordedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    notes: String,
  },
  { timestamps: true }
);

export const CodSettlement = mongoose.model<ICodSettlement>('CodSettlement', CodSettlementSchema);
