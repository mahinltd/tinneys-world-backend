import mongoose, { Schema, type Document } from 'mongoose';

// 107. Product Warranty Records & Claims
export interface IWarrantyRecord extends Document {
  warrantyNumber: string;
  orderId: mongoose.Types.ObjectId;
  orderNumber: string;
  productId: mongoose.Types.ObjectId;
  sku: string;
  customerMobile: string;
  userId?: mongoose.Types.ObjectId;
  durationMonths: number;
  warrantyType: 'brand' | 'seller' | 'manufacturer';
  startDate: Date;
  expiryDate: Date;
  status: 'active' | 'claimed' | 'under_service' | 'resolved' | 'expired';
  claimNotes: Array<{
    note: string;
    status: string;
    actorId?: mongoose.Types.ObjectId;
    createdAt: Date;
  }>;
  createdAt: Date;
  updatedAt: Date;
}

const WarrantyRecordSchema = new Schema<IWarrantyRecord>(
  {
    warrantyNumber: { type: String, required: true, unique: true, index: true },
    orderId: { type: Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
    orderNumber: { type: String, required: true, index: true },
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    sku: { type: String, required: true },
    customerMobile: { type: String, required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    durationMonths: { type: Number, required: true, min: 1 },
    warrantyType: { type: String, enum: ['brand', 'seller', 'manufacturer'], default: 'seller' },
    startDate: { type: Date, required: true },
    expiryDate: { type: Date, required: true, index: true },
    status: {
      type: String,
      enum: ['active', 'claimed', 'under_service', 'resolved', 'expired'],
      default: 'active',
    },
    claimNotes: [
      {
        note: String,
        status: String,
        actorId: { type: Schema.Types.ObjectId, ref: 'User' },
        createdAt: { type: Date, default: Date.now },
      },
    ],
  },
  { timestamps: true }
);

export const WarrantyRecord = mongoose.model<IWarrantyRecord>('WarrantyRecord', WarrantyRecordSchema);

// 117 & 153. Multi-Person Approval Workflow
export interface IApprovalRequest extends Document {
  requestCode: string;
  actionType: 'stock_adjustment' | 'large_discount' | 'refund' | 'price_change';
  resourceType: string;
  resourceId: string;
  payload: Record<string, unknown>;
  reason: string;
  requestedBy: mongoose.Types.ObjectId;
  status: 'pending' | 'approved' | 'rejected' | 'executed';
  decidedBy?: mongoose.Types.ObjectId;
  decisionNote?: string;
  decidedAt?: Date;
  executedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const ApprovalRequestSchema = new Schema<IApprovalRequest>(
  {
    requestCode: { type: String, required: true, unique: true },
    actionType: {
      type: String,
      enum: ['stock_adjustment', 'large_discount', 'refund', 'price_change'],
      required: true,
      index: true,
    },
    resourceType: { type: String, required: true },
    resourceId: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, required: true },
    reason: { type: String, required: true },
    requestedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    status: {
      type: String,
      enum: ['pending', 'approved', 'rejected', 'executed'],
      default: 'pending',
      index: true,
    },
    decidedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    decisionNote: String,
    decidedAt: Date,
    executedAt: Date,
  },
  { timestamps: true }
);

export const ApprovalRequest = mongoose.model<IApprovalRequest>('ApprovalRequest', ApprovalRequestSchema);

// 157 & 158. Multi-Branch Operations
export interface IBranch extends Document {
  name: string;
  code: string;
  division: string;
  district: string;
  address: string;
  phone?: string;
  managerId?: mongoose.Types.ObjectId;
  warehouseId?: mongoose.Types.ObjectId;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const BranchSchema = new Schema<IBranch>(
  {
    name: { type: String, required: true, trim: true },
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    division: { type: String, required: true },
    district: { type: String, required: true },
    address: { type: String, required: true },
    phone: String,
    managerId: { type: Schema.Types.ObjectId, ref: 'User' },
    warehouseId: { type: Schema.Types.ObjectId, ref: 'Warehouse' },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true }
);

export const Branch = mongoose.model<IBranch>('Branch', BranchSchema);

// 155. Staff Task Management
export interface IStaffTask extends Document {
  title: string;
  description?: string;
  assignedTo: mongoose.Types.ObjectId;
  createdBy: mongoose.Types.ObjectId;
  relatedOrderNumber?: string;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  status: 'todo' | 'in_progress' | 'completed' | 'cancelled';
  dueDate?: Date;
  completedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const StaffTaskSchema = new Schema<IStaffTask>(
  {
    title: { type: String, required: true, trim: true },
    description: String,
    assignedTo: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    relatedOrderNumber: String,
    priority: { type: String, enum: ['low', 'medium', 'high', 'urgent'], default: 'medium' },
    status: {
      type: String,
      enum: ['todo', 'in_progress', 'completed', 'cancelled'],
      default: 'todo',
      index: true,
    },
    dueDate: Date,
    completedAt: Date,
  },
  { timestamps: true }
);

export const StaffTask = mongoose.model<IStaffTask>('StaffTask', StaffTaskSchema);

// 175. Dynamic Product Collections
export interface IProductCollection extends Document {
  title: { bn: string; en: string };
  slug: string;
  description?: { bn?: string; en?: string };
  bannerUrl?: string;
  productIds: mongoose.Types.ObjectId[];
  filterQuery?: Record<string, unknown>;
  isPublished: boolean;
  publishAt?: Date;
  unpublishAt?: Date;
  displayOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

const ProductCollectionSchema = new Schema<IProductCollection>(
  {
    title: { bn: { type: String, required: true }, en: { type: String, required: true } },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    description: { bn: String, en: String },
    bannerUrl: String,
    productIds: [{ type: Schema.Types.ObjectId, ref: 'Product' }],
    filterQuery: Schema.Types.Mixed,
    isPublished: { type: Boolean, default: true, index: true },
    publishAt: Date,
    unpublishAt: Date,
    displayOrder: { type: Number, default: 0 },
  },
  { timestamps: true }
);

export const ProductCollection = mongoose.model<IProductCollection>(
  'ProductCollection',
  ProductCollectionSchema
);

// 150. Promotional Popup Management
export interface IPromoPopup extends Document {
  title: { bn: string; en: string };
  body?: { bn?: string; en?: string };
  imageUrl?: string;
  ctaText?: { bn?: string; en?: string };
  ctaUrl?: string;
  couponCode?: string;
  targetPages: string[]; // e.g., ['home', 'category', 'cart', 'checkout', 'all']
  targetSegments: string[];
  delaySeconds: number;
  frequencyCapHours: number;
  startDate: Date;
  endDate: Date;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const PromoPopupSchema = new Schema<IPromoPopup>(
  {
    title: { bn: { type: String, required: true }, en: { type: String, required: true } },
    body: { bn: String, en: String },
    imageUrl: String,
    ctaText: { bn: String, en: String },
    ctaUrl: String,
    couponCode: String,
    targetPages: { type: [String], default: ['all'] },
    targetSegments: { type: [String], default: [] },
    delaySeconds: { type: Number, default: 3, min: 0 },
    frequencyCapHours: { type: Number, default: 24, min: 0 },
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true }
);

export const PromoPopup = mongoose.model<IPromoPopup>('PromoPopup', PromoPopupSchema);

// 181. Active Login Session & Device Management
export interface IUserSession extends Document {
  userId: mongoose.Types.ObjectId;
  jti: string;
  ipAddress?: string;
  userAgent?: string;
  deviceLabel?: string;
  isRevoked: boolean;
  lastActiveAt: Date;
  expiresAt: Date;
  createdAt: Date;
}

const UserSessionSchema = new Schema<IUserSession>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    jti: { type: String, required: true, unique: true, index: true },
    ipAddress: String,
    userAgent: String,
    deviceLabel: String,
    isRevoked: { type: Boolean, default: false, index: true },
    lastActiveAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
  },
  { timestamps: true }
);

export const UserSession = mongoose.model<IUserSession>('UserSession', UserSessionSchema);

// 187. Security Event Monitoring
export interface ISecurityEvent extends Document {
  eventType:
    | 'failed_login'
    | 'account_locked'
    | 'suspicious_order'
    | 'rate_limit_hit'
    | 'unauthorized_access'
    | '2fa_failed'
    | 'sensitive_action_confirmed'
    | 'session_revoked'
    | 'config_rollback';
  severity: 'low' | 'medium' | 'high' | 'critical';
  userId?: mongoose.Types.ObjectId;
  identifier?: string;
  ipAddress?: string;
  userAgent?: string;
  details?: Record<string, unknown>;
  expiresAt: Date;
  createdAt: Date;
}

const SecurityEventSchema = new Schema<ISecurityEvent>(
  {
    eventType: { type: String, required: true, index: true },
    severity: { type: String, enum: ['low', 'medium', 'high', 'critical'], default: 'medium', index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    identifier: String,
    ipAddress: String,
    userAgent: String,
    details: Schema.Types.Mixed,
    expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

export const SecurityEvent = mongoose.model<ISecurityEvent>('SecurityEvent', SecurityEventSchema);

// 190. Site Configuration Version History & Rollback
export interface ISiteConfigRevision extends Document {
  version: number;
  snapshot: Record<string, unknown>;
  changedBy: mongoose.Types.ObjectId;
  note?: string;
  createdAt: Date;
}

const SiteConfigRevisionSchema = new Schema<ISiteConfigRevision>(
  {
    version: { type: Number, required: true, unique: true },
    snapshot: { type: Schema.Types.Mixed, required: true },
    changedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    note: String,
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

export const SiteConfigRevision = mongoose.model<ISiteConfigRevision>(
  'SiteConfigRevision',
  SiteConfigRevisionSchema
);

// 186. Backup Snapshots for Disaster Recovery Restore
export interface IBackupSnapshot extends Document {
  snapshotCode: string;
  createdBy: mongoose.Types.ObjectId;
  siteConfig: Record<string, unknown>;
  roles: Array<Record<string, unknown>>;
  counts: Record<string, number>;
  createdAt: Date;
}

const BackupSnapshotSchema = new Schema<IBackupSnapshot>(
  {
    snapshotCode: { type: String, required: true, unique: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    siteConfig: { type: Schema.Types.Mixed, required: true },
    roles: { type: Schema.Types.Mixed, default: [] },
    counts: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

export const BackupSnapshot = mongoose.model<IBackupSnapshot>('BackupSnapshot', BackupSnapshotSchema);

// 196. Automated Notification Rules
export interface INotificationRule extends Document {
  name: string;
  eventKey: string;
  delayMinutes: number;
  channels: { sms: boolean; email: boolean; push: boolean; whatsapp: boolean };
  conditions?: Record<string, unknown>;
  isEnabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const NotificationRuleSchema = new Schema<INotificationRule>(
  {
    name: { type: String, required: true },
    eventKey: { type: String, required: true, index: true },
    delayMinutes: { type: Number, default: 0, min: 0 },
    channels: {
      sms: { type: Boolean, default: false },
      email: { type: Boolean, default: true },
      push: { type: Boolean, default: true },
      whatsapp: { type: Boolean, default: false },
    },
    conditions: Schema.Types.Mixed,
    isEnabled: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const NotificationRule = mongoose.model<INotificationRule>(
  'NotificationRule',
  NotificationRuleSchema
);

// 197. Email Template Management
export interface IEmailTemplate extends Document {
  key: string;
  name: string;
  subject: { bn: string; en: string };
  htmlBody: { bn: string; en: string };
  variables: string[];
  isActive: boolean;
  updatedBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const EmailTemplateSchema = new Schema<IEmailTemplate>(
  {
    key: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true },
    subject: { bn: { type: String, required: true }, en: { type: String, required: true } },
    htmlBody: { bn: { type: String, required: true }, en: { type: String, required: true } },
    variables: [String],
    isActive: { type: Boolean, default: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

export const EmailTemplate = mongoose.model<IEmailTemplate>('EmailTemplate', EmailTemplateSchema);

// 198. SMS Template Management
export interface ISmsTemplate extends Document {
  key: string;
  name: string;
  body: { bn: string; en: string };
  variables: string[];
  isActive: boolean;
  updatedBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const SmsTemplateSchema = new Schema<ISmsTemplate>(
  {
    key: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true },
    body: { bn: { type: String, required: true }, en: { type: String, required: true } },
    variables: [String],
    isActive: { type: Boolean, default: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

export const SmsTemplate = mongoose.model<ISmsTemplate>('SmsTemplate', SmsTemplateSchema);
