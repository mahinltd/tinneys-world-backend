import mongoose, { Schema, type Document } from 'mongoose';

export interface INotificationTemplate extends Document {
  eventKey:
    | 'order_received'
    | 'order_confirmed'
    | 'order_shipped'
    | 'order_delivered'
    | 'order_cancelled'
    | 'payment_received'
    | 'refund_processed'
    | 'back_in_stock'
    | 'price_drop'
    | 'campaign_started'
    | 'special_offer'
    | 'abandoned_cart';
  channels: {
    sms: boolean;
    email: boolean;
    push: boolean;
    whatsapp: boolean;
  };
  title: { bn: string; en: string };
  body: { bn: string; en: string };
  isEnabled: boolean;
}

const NotificationTemplateSchema = new Schema<INotificationTemplate>(
  {
    eventKey: { type: String, required: true, unique: true },
    channels: {
      sms: { type: Boolean, default: true },
      email: { type: Boolean, default: true },
      push: { type: Boolean, default: true },
      whatsapp: { type: Boolean, default: false },
    },
    title: { bn: { type: String, required: true }, en: { type: String, required: true } },
    body: { bn: { type: String, required: true }, en: { type: String, required: true } },
    isEnabled: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const NotificationTemplate = mongoose.model<INotificationTemplate>(
  'NotificationTemplate',
  NotificationTemplateSchema
);

// TTL-indexed Notification history (NOTIFICATION_TTL_DAYS)
export interface INotification extends Document {
  userId?: mongoose.Types.ObjectId;
  channel: 'in_app' | 'push' | 'email' | 'whatsapp';
  eventKey: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  isRead: boolean;
  status: 'queued' | 'sent' | 'failed';
  expiresAt: Date;
  createdAt: Date;
}

const NotificationSchema = new Schema<INotification>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    channel: { type: String, enum: ['in_app', 'push', 'email', 'whatsapp'], required: true },
    eventKey: { type: String, required: true },
    title: { type: String, required: true },
    body: { type: String, required: true },
    data: Schema.Types.Mixed,
    isRead: { type: Boolean, default: false },
    status: { type: String, enum: ['queued', 'sent', 'failed'], default: 'sent' },
    expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
  },
  { timestamps: true }
);

export const Notification = mongoose.model<INotification>('Notification', NotificationSchema);

// TTL-indexed SMS Log (SMS_LOG_TTL_DAYS)
export interface ISmsLog extends Document {
  mobile: string;
  message: string;
  provider: string;
  eventKey?: string;
  status: 'sent' | 'failed';
  providerMessageId?: string;
  error?: string;
  expiresAt: Date;
  createdAt: Date;
}

const SmsLogSchema = new Schema<ISmsLog>(
  {
    mobile: { type: String, required: true, index: true },
    message: { type: String, required: true },
    provider: { type: String, required: true },
    eventKey: String,
    status: { type: String, enum: ['sent', 'failed'], required: true },
    providerMessageId: String,
    error: String,
    expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

export const SmsLog = mongoose.model<ISmsLog>('SmsLog', SmsLogSchema);

// TTL-indexed Audit Log (AUDIT_LOG_TTL_DAYS)
export interface IAuditLog extends Document {
  actorId?: mongoose.Types.ObjectId;
  actorEmail?: string;
  actorRole?: string;
  action: string;
  resource: string;
  resourceId?: string;
  before?: unknown;
  after?: unknown;
  ipAddress?: string;
  userAgent?: string;
  expiresAt: Date;
  createdAt: Date;
}

const AuditLogSchema = new Schema<IAuditLog>(
  {
    actorId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    actorEmail: String,
    actorRole: String,
    action: { type: String, required: true, index: true },
    resource: { type: String, required: true, index: true },
    resourceId: String,
    before: Schema.Types.Mixed,
    after: Schema.Types.Mixed,
    ipAddress: String,
    userAgent: String,
    expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

export const AuditLog = mongoose.model<IAuditLog>('AuditLog', AuditLogSchema);

export interface INewsletterSubscriber extends Document {
  email: string;
  language: 'bn' | 'en';
  isActive: boolean;
  subscribedAt: Date;
}

const NewsletterSubscriberSchema = new Schema<INewsletterSubscriber>({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  language: { type: String, enum: ['bn', 'en'], default: 'bn' },
  isActive: { type: Boolean, default: true },
  subscribedAt: { type: Date, default: Date.now },
});

export const NewsletterSubscriber = mongoose.model<INewsletterSubscriber>(
  'NewsletterSubscriber',
  NewsletterSubscriberSchema
);

export interface IApiKey extends Document {
  name: string;
  keyPrefix: string;
  keyHash: string;
  permissions: string[];
  isActive: boolean;
  expiresAt?: Date;
  lastUsedAt?: Date;
  createdBy: mongoose.Types.ObjectId;
  createdAt: Date;
}

const ApiKeySchema = new Schema<IApiKey>(
  {
    name: { type: String, required: true },
    keyPrefix: { type: String, required: true },
    keyHash: { type: String, required: true, unique: true },
    permissions: [String],
    isActive: { type: Boolean, default: true },
    expiresAt: Date,
    lastUsedAt: Date,
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

export const ApiKey = mongoose.model<IApiKey>('ApiKey', ApiKeySchema);

export interface IWebhookEndpoint extends Document {
  name: string;
  url: string;
  events: string[];
  secretEncrypted: string;
  isActive: boolean;
  createdAt: Date;
}

const WebhookEndpointSchema = new Schema<IWebhookEndpoint>(
  {
    name: { type: String, required: true },
    url: { type: String, required: true },
    events: [String],
    secretEncrypted: { type: String, required: true },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const WebhookEndpoint = mongoose.model<IWebhookEndpoint>(
  'WebhookEndpoint',
  WebhookEndpointSchema
);

export interface IWebhookLog extends Document {
  webhookId: mongoose.Types.ObjectId;
  event: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'delivered' | 'failed';
  attempts: number;
  responseCode?: number;
  lastError?: string;
  nextRetryAt?: Date;
  createdAt: Date;
}

const WebhookLogSchema = new Schema<IWebhookLog>(
  {
    webhookId: { type: Schema.Types.ObjectId, ref: 'WebhookEndpoint', required: true, index: true },
    event: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, required: true },
    status: { type: String, enum: ['pending', 'delivered', 'failed'], default: 'pending', index: true },
    attempts: { type: Number, default: 0 },
    responseCode: Number,
    lastError: String,
    nextRetryAt: Date,
  },
  { timestamps: true }
);

export const WebhookLog = mongoose.model<IWebhookLog>('WebhookLog', WebhookLogSchema);

export interface IExpenseEntry extends Document {
  title: string;
  category: 'marketing' | 'courier' | 'salary' | 'rent' | 'utilities' | 'inventory' | 'other';
  amount: number;
  date: Date;
  notes?: string;
  recordedBy: mongoose.Types.ObjectId;
}

const ExpenseEntrySchema = new Schema<IExpenseEntry>(
  {
    title: { type: String, required: true },
    category: {
      type: String,
      enum: ['marketing', 'courier', 'salary', 'rent', 'utilities', 'inventory', 'other'],
      required: true,
    },
    amount: { type: Number, required: true, min: 0 },
    date: { type: Date, default: Date.now, index: true },
    notes: String,
    recordedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

export const ExpenseEntry = mongoose.model<IExpenseEntry>('ExpenseEntry', ExpenseEntrySchema);

export interface ISearchHistory extends Document {
  query: string;
  normalizedQuery: string;
  userId?: mongoose.Types.ObjectId;
  sessionId?: string;
  resultCount: number;
  createdAt: Date;
}

const SearchHistorySchema = new Schema<ISearchHistory>(
  {
    query: { type: String, required: true, trim: true },
    normalizedQuery: { type: String, required: true, lowercase: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    sessionId: { type: String, index: true },
    resultCount: { type: Number, default: 0 },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

export const SearchHistory = mongoose.model<ISearchHistory>('SearchHistory', SearchHistorySchema);
