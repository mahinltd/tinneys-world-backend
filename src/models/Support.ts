import mongoose, { Schema, type Document } from 'mongoose';

export interface ISupportTicket extends Document {
  ticketNumber: string;
  userId?: mongoose.Types.ObjectId;
  customerName: string;
  customerMobile: string;
  customerEmail?: string;
  orderNumber?: string;
  category: 'order_complaint' | 'return_support' | 'refund_support' | 'delivery' | 'product_inquiry' | 'general';
  priority: 'low' | 'medium' | 'high' | 'urgent';
  status: 'open' | 'in_progress' | 'waiting_customer' | 'resolved' | 'closed';
  subject: string;
  description: string;
  assignedStaffId?: mongoose.Types.ObjectId;
  internalNotes: Array<{
    staffId: mongoose.Types.ObjectId;
    note: string;
    createdAt: Date;
  }>;
  callLogs: Array<{
    staffId: mongoose.Types.ObjectId;
    direction: 'inbound' | 'outbound';
    summary: string;
    durationSeconds?: number;
    loggedAt: Date;
  }>;
  firstResponseAt?: Date;
  resolvedAt?: Date;
  complaintDetails?: {
    complaintType?: 'product_quality' | 'late_delivery' | 'wrong_item' | 'overcharge' | 'staff_behavior' | 'other';
    resolutionSummary?: string;
    compensationAmount?: number;
    resolvedBy?: mongoose.Types.ObjectId;
  };
  createdAt: Date;
  updatedAt: Date;
}

const SupportTicketSchema = new Schema<ISupportTicket>(
  {
    ticketNumber: { type: String, required: true, unique: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    customerName: { type: String, required: true },
    customerMobile: { type: String, required: true },
    customerEmail: String,
    orderNumber: String,
    category: {
      type: String,
      enum: ['order_complaint', 'return_support', 'refund_support', 'delivery', 'product_inquiry', 'general'],
      default: 'general',
    },
    priority: { type: String, enum: ['low', 'medium', 'high', 'urgent'], default: 'medium', index: true },
    status: {
      type: String,
      enum: ['open', 'in_progress', 'waiting_customer', 'resolved', 'closed'],
      default: 'open',
      index: true,
    },
    subject: { type: String, required: true },
    description: { type: String, required: true },
    assignedStaffId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    internalNotes: [
      {
        staffId: { type: Schema.Types.ObjectId, ref: 'User' },
        note: String,
        createdAt: { type: Date, default: Date.now },
      },
    ],
    callLogs: [
      {
        staffId: { type: Schema.Types.ObjectId, ref: 'User' },
        direction: { type: String, enum: ['inbound', 'outbound'] },
        summary: String,
        durationSeconds: Number,
        loggedAt: { type: Date, default: Date.now },
      },
    ],
    firstResponseAt: Date,
    resolvedAt: Date,
    complaintDetails: {
      complaintType: {
        type: String,
        enum: ['product_quality', 'late_delivery', 'wrong_item', 'overcharge', 'staff_behavior', 'other'],
      },
      resolutionSummary: String,
      compensationAmount: Number,
      resolvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    },
  },
  { timestamps: true }
);

export const SupportTicket = mongoose.model<ISupportTicket>('SupportTicket', SupportTicketSchema);

export interface IChatMessage extends Document {
  conversationId: string;
  ticketId?: mongoose.Types.ObjectId;
  senderType: 'customer' | 'guest' | 'staff';
  senderId?: mongoose.Types.ObjectId;
  senderName: string;
  message: string;
  attachments: string[];
  isRead: boolean;
  createdAt: Date;
}

const ChatMessageSchema = new Schema<IChatMessage>(
  {
    conversationId: { type: String, required: true, index: true },
    ticketId: { type: Schema.Types.ObjectId, ref: 'SupportTicket' },
    senderType: { type: String, enum: ['customer', 'guest', 'staff'], required: true },
    senderId: { type: Schema.Types.ObjectId, ref: 'User' },
    senderName: { type: String, required: true },
    message: { type: String, required: true },
    attachments: [String],
    isRead: { type: Boolean, default: false },
  },
  { timestamps: true }
);

export const ChatMessage = mongoose.model<IChatMessage>('ChatMessage', ChatMessageSchema);

export interface IFaqItem extends Document {
  question: { bn: string; en: string };
  answer: { bn: string; en: string };
  category: string;
  displayOrder: number;
  isActive: boolean;
}

const FaqItemSchema = new Schema<IFaqItem>(
  {
    question: { bn: { type: String, required: true }, en: { type: String, required: true } },
    answer: { bn: { type: String, required: true }, en: { type: String, required: true } },
    category: { type: String, default: 'general' },
    displayOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const FaqItem = mongoose.model<IFaqItem>('FaqItem', FaqItemSchema);
