import mongoose, { Schema, type Document } from 'mongoose';

export interface IWarehouse extends Document {
  name: string;
  code: string;
  address: string;
  division: string;
  district: string;
  phone?: string;
  isDefault: boolean;
  isActive: boolean;
  staffIds: mongoose.Types.ObjectId[];
  createdAt: Date;
  updatedAt: Date;
}

const WarehouseSchema = new Schema<IWarehouse>(
  {
    name: { type: String, required: true, trim: true },
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    address: { type: String, required: true },
    division: { type: String, required: true },
    district: { type: String, required: true },
    phone: String,
    isDefault: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
    staffIds: [{ type: Schema.Types.ObjectId, ref: 'User' }],
  },
  { timestamps: true }
);

export const Warehouse = mongoose.model<IWarehouse>('Warehouse', WarehouseSchema);

export interface IWarehouseStock extends Document {
  warehouseId: mongoose.Types.ObjectId;
  productId: mongoose.Types.ObjectId;
  variationId?: mongoose.Types.ObjectId;
  sku: string;
  quantity: number;
  reservedQuantity: number;
  reorderLevel: number;
  batches: Array<{
    batchNumber: string;
    quantity: number;
    manufacturedAt?: Date;
    expiryDate?: Date;
    unitCost?: number;
  }>;
  updatedAt: Date;
}

const WarehouseStockSchema = new Schema<IWarehouseStock>(
  {
    warehouseId: { type: Schema.Types.ObjectId, ref: 'Warehouse', required: true, index: true },
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true, index: true },
    variationId: { type: Schema.Types.ObjectId },
    sku: { type: String, required: true, index: true },
    quantity: { type: Number, default: 0, min: 0 },
    reservedQuantity: { type: Number, default: 0, min: 0 },
    reorderLevel: { type: Number, default: 5 },
    batches: [
      {
        batchNumber: { type: String, required: true },
        quantity: { type: Number, required: true, min: 0 },
        manufacturedAt: Date,
        expiryDate: { type: Date, index: true },
        unitCost: Number,
      },
    ],
  },
  { timestamps: true }
);

WarehouseStockSchema.index({ warehouseId: 1, productId: 1, variationId: 1 }, { unique: true });

export const WarehouseStock = mongoose.model<IWarehouseStock>('WarehouseStock', WarehouseStockSchema);

export interface IStockMovement extends Document {
  productId: mongoose.Types.ObjectId;
  variationId?: mongoose.Types.ObjectId;
  sku: string;
  warehouseId?: mongoose.Types.ObjectId;
  type:
    | 'purchase_in'
    | 'order_reserve'
    | 'order_deduct'
    | 'order_release'
    | 'manual_adjustment'
    | 'transfer_out'
    | 'transfer_in'
    | 'return_restock'
    | 'damage_writeoff'
    | 'expiry_writeoff'
    | 'partial_cancel_restock';
  quantityDelta: number;
  previousStock: number;
  newStock: number;
  unitCost?: number;
  referenceType?: string;
  referenceId?: string;
  note?: string;
  actorId?: mongoose.Types.ObjectId;
  createdAt: Date;
}

const StockMovementSchema = new Schema<IStockMovement>(
  {
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true, index: true },
    variationId: { type: Schema.Types.ObjectId },
    sku: { type: String, required: true },
    warehouseId: { type: Schema.Types.ObjectId, ref: 'Warehouse' },
    type: {
      type: String,
      enum: [
        'purchase_in',
        'order_reserve',
        'order_deduct',
        'order_release',
        'manual_adjustment',
        'transfer_out',
        'transfer_in',
        'return_restock',
        'damage_writeoff',
        'expiry_writeoff',
        'partial_cancel_restock',
      ],
      required: true,
    },
    quantityDelta: { type: Number, required: true },
    previousStock: { type: Number, required: true },
    newStock: { type: Number, required: true },
    unitCost: Number,
    referenceType: String,
    referenceId: String,
    note: String,
    actorId: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

export const StockMovement = mongoose.model<IStockMovement>('StockMovement', StockMovementSchema);

export interface ISupplier extends Document {
  name: string;
  companyName?: string;
  phone: string;
  email?: string;
  address?: string;
  totalPurchasedAmount: number;
  totalPaidAmount: number;
  dueAmount: number;
  isActive: boolean;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

const SupplierSchema = new Schema<ISupplier>(
  {
    name: { type: String, required: true, trim: true },
    companyName: String,
    phone: { type: String, required: true, trim: true },
    email: String,
    address: String,
    totalPurchasedAmount: { type: Number, default: 0 },
    totalPaidAmount: { type: Number, default: 0 },
    dueAmount: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
    notes: String,
  },
  { timestamps: true }
);

export const Supplier = mongoose.model<ISupplier>('Supplier', SupplierSchema);

export interface IPurchaseOrder extends Document {
  poNumber: string;
  supplierId: mongoose.Types.ObjectId;
  warehouseId: mongoose.Types.ObjectId;
  items: Array<{
    productId: mongoose.Types.ObjectId;
    variationId?: mongoose.Types.ObjectId;
    sku: string;
    quantityOrdered: number;
    quantityReceived: number;
    unitPurchasePrice: number;
  }>;
  totalAmount: number;
  paidAmount: number;
  paymentStatus: 'unpaid' | 'partial' | 'paid';
  status: 'draft' | 'ordered' | 'partially_received' | 'received' | 'cancelled';
  receivedAt?: Date;
  createdBy?: mongoose.Types.ObjectId;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

const PurchaseOrderSchema = new Schema<IPurchaseOrder>(
  {
    poNumber: { type: String, required: true, unique: true },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier', required: true, index: true },
    warehouseId: { type: Schema.Types.ObjectId, ref: 'Warehouse', required: true },
    items: [
      {
        productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
        variationId: Schema.Types.ObjectId,
        sku: String,
        quantityOrdered: { type: Number, required: true, min: 1 },
        quantityReceived: { type: Number, default: 0 },
        unitPurchasePrice: { type: Number, required: true, min: 0 },
      },
    ],
    totalAmount: { type: Number, required: true },
    paidAmount: { type: Number, default: 0 },
    paymentStatus: { type: String, enum: ['unpaid', 'partial', 'paid'], default: 'unpaid' },
    status: {
      type: String,
      enum: ['draft', 'ordered', 'partially_received', 'received', 'cancelled'],
      default: 'draft',
    },
    receivedAt: Date,
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    notes: String,
  },
  { timestamps: true }
);

export const PurchaseOrder = mongoose.model<IPurchaseOrder>('PurchaseOrder', PurchaseOrderSchema);

export interface IStockDamage extends Document {
  damageCode: string;
  warehouseId?: mongoose.Types.ObjectId;
  productId: mongoose.Types.ObjectId;
  variationId?: mongoose.Types.ObjectId;
  sku: string;
  quantity: number;
  reason: 'damaged_in_transit' | 'warehouse_damage' | 'expired' | 'defective' | 'lost' | 'other';
  batchNumber?: string;
  estimatedLoss: number;
  evidenceUrls: string[];
  note?: string;
  reportedBy: mongoose.Types.ObjectId;
  createdAt: Date;
}

const StockDamageSchema = new Schema<IStockDamage>(
  {
    damageCode: { type: String, required: true, unique: true },
    warehouseId: { type: Schema.Types.ObjectId, ref: 'Warehouse', index: true },
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true, index: true },
    variationId: { type: Schema.Types.ObjectId },
    sku: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1 },
    reason: {
      type: String,
      enum: ['damaged_in_transit', 'warehouse_damage', 'expired', 'defective', 'lost', 'other'],
      required: true,
    },
    batchNumber: String,
    estimatedLoss: { type: Number, default: 0, min: 0 },
    evidenceUrls: [String],
    note: String,
    reportedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

export const StockDamage = mongoose.model<IStockDamage>('StockDamage', StockDamageSchema);
