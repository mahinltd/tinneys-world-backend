import { Router } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { PERMISSIONS } from '../../config/roles';
import { optionalAuth, requireAuth, requirePermission } from '../../middleware/auth';
import { AppError, asyncHandler } from '../../middleware/errorHandler';
import { createRateLimiter } from '../../middleware/rateLimit';
import { requireDatabase, validateBody } from '../../middleware/validate';
import { Order } from '../../models/Order';
import { Product } from '../../models/Product';
import { ProductReview } from '../../models/Review';
import { ChatMessage, FaqItem, SupportTicket } from '../../models/Support';
import { generateRandomToken } from '../../utils/security';

export const supportRouter = Router();

// --- Public FAQ ---
supportRouter.get(
  '/faqs',
  requireDatabase,
  asyncHandler(async (_req, res) => {
    const faqs = await FaqItem.find({ isActive: true }).sort({ displayOrder: 1 }).lean();
    res.json({ success: true, data: faqs });
  })
);

supportRouter.post(
  '/admin/faqs',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SUPPORT_MANAGE),
  validateBody(
    z.object({
      question: z.object({ bn: z.string(), en: z.string() }),
      answer: z.object({ bn: z.string(), en: z.string() }),
      category: z.string().optional(),
      displayOrder: z.number().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const faq = await FaqItem.create(req.body);
    res.status(201).json({ success: true, data: faq });
  })
);

// --- Support Tickets & Contact Form (Sections 40-41) ---
supportRouter.post(
  '/tickets',
  createRateLimiter('contact'),
  requireDatabase,
  optionalAuth,
  validateBody(
    z.object({
      customerName: z.string().min(2),
      customerMobile: z.string().min(10),
      customerEmail: z.string().email().optional(),
      orderNumber: z.string().optional(),
      category: z
        .enum(['order_complaint', 'return_support', 'refund_support', 'delivery', 'product_inquiry', 'general'])
        .default('general'),
      priority: z.enum(['low', 'medium', 'high', 'urgent']).default('medium'),
      subject: z.string().min(3).max(200),
      description: z.string().min(5).max(2000),
    })
  ),
  asyncHandler(async (req, res) => {
    const ticket = await SupportTicket.create({
      ...req.body,
      ticketNumber: `TKT-${generateRandomToken(3).toUpperCase()}`,
      userId: req.auth?.userId,
    });
    res.status(201).json({ success: true, data: ticket });
  })
);

supportRouter.get(
  '/my-tickets',
  requireDatabase,
  requireAuth,
  asyncHandler(async (req, res) => {
    const tickets = await SupportTicket.find({ userId: req.auth!.userId }).sort({ createdAt: -1 }).lean();
    res.json({ success: true, data: tickets });
  })
);

supportRouter.get(
  '/admin/tickets',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SUPPORT_MANAGE),
  asyncHandler(async (req, res) => {
    const filter: Record<string, unknown> = {};
    if (req.query.status) filter.status = String(req.query.status);
    if (req.query.priority) filter.priority = String(req.query.priority);
    if (req.query.assignedStaffId) filter.assignedStaffId = String(req.query.assignedStaffId);
    const tickets = await SupportTicket.find(filter).sort({ createdAt: -1 }).limit(100).lean();
    res.json({ success: true, data: tickets });
  })
);

supportRouter.patch(
  '/admin/tickets/:id',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SUPPORT_MANAGE),
  validateBody(
    z.object({
      status: z.enum(['open', 'in_progress', 'waiting_customer', 'resolved', 'closed']).optional(),
      priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
      assignedStaffId: z.string().optional(),
      internalNote: z.string().optional(),
      callLog: z
        .object({
          direction: z.enum(['inbound', 'outbound']),
          summary: z.string(),
          durationSeconds: z.number().optional(),
        })
        .optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const ticket = await SupportTicket.findById(req.params.id);
    if (!ticket) throw new AppError(404, 'NOT_FOUND', 'TICKET_NOT_FOUND');

    if (req.body.status) {
      ticket.status = req.body.status;
      if (req.body.status === 'resolved') ticket.resolvedAt = new Date();
    }
    if (req.body.priority) ticket.priority = req.body.priority;
    if (req.body.assignedStaffId) ticket.assignedStaffId = req.body.assignedStaffId as unknown as never;
    if (!ticket.firstResponseAt) ticket.firstResponseAt = new Date();
    if (req.body.internalNote) {
      ticket.internalNotes.push({
        staffId: req.auth!.userId as unknown as never,
        note: req.body.internalNote,
        createdAt: new Date(),
      });
    }
    if (req.body.callLog) {
      ticket.callLogs.push({
        staffId: req.auth!.userId as unknown as never,
        ...req.body.callLog,
        loggedAt: new Date(),
      });
    }
    await ticket.save();
    res.json({ success: true, data: ticket });
  })
);

// --- Dedicated Customer Complaint Management (Section 139) ---
supportRouter.post(
  '/complaints',
  createRateLimiter('contact'),
  requireDatabase,
  optionalAuth,
  validateBody(
    z.object({
      customerName: z.string().min(2),
      customerMobile: z.string().min(10),
      customerEmail: z.string().email().optional(),
      orderNumber: z.string().optional(),
      complaintType: z.enum([
        'product_quality',
        'late_delivery',
        'wrong_item',
        'overcharge',
        'staff_behavior',
        'other',
      ]),
      priority: z.enum(['low', 'medium', 'high', 'urgent']).default('high'),
      subject: z.string().min(3).max(200),
      description: z.string().min(5).max(2000),
    })
  ),
  asyncHandler(async (req, res) => {
    const ticket = await SupportTicket.create({
      ticketNumber: `CMP-${generateRandomToken(3).toUpperCase()}`,
      userId: req.auth?.userId,
      customerName: req.body.customerName,
      customerMobile: req.body.customerMobile,
      customerEmail: req.body.customerEmail,
      orderNumber: req.body.orderNumber,
      category: 'order_complaint',
      priority: req.body.priority,
      subject: req.body.subject,
      description: req.body.description,
      complaintDetails: {
        complaintType: req.body.complaintType,
      },
    });
    res.status(201).json({ success: true, data: ticket });
  })
);

supportRouter.get(
  '/admin/complaints',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SUPPORT_MANAGE),
  asyncHandler(async (req, res) => {
    const filter: Record<string, unknown> = { category: 'order_complaint' };
    if (req.query.status) filter.status = String(req.query.status);
    if (req.query.complaintType) filter['complaintDetails.complaintType'] = String(req.query.complaintType);
    const complaints = await SupportTicket.find(filter).sort({ createdAt: -1 }).limit(100).lean();
    res.json({ success: true, data: complaints });
  })
);

supportRouter.patch(
  '/admin/complaints/:id/resolve',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SUPPORT_MANAGE),
  validateBody(
    z.object({
      resolutionSummary: z.string().min(5).max(1000),
      compensationAmount: z.number().min(0).optional(),
      status: z.enum(['resolved', 'closed']).default('resolved'),
    })
  ),
  asyncHandler(async (req, res) => {
    const updated = await SupportTicket.findByIdAndUpdate(
      req.params.id,
      {
        $set: {
          status: req.body.status,
          resolvedAt: new Date(),
          'complaintDetails.resolutionSummary': req.body.resolutionSummary,
          'complaintDetails.compensationAmount': req.body.compensationAmount ?? 0,
          'complaintDetails.resolvedBy': req.auth!.userId,
        },
      },
      { new: true }
    );
    if (!updated) throw new AppError(404, 'NOT_FOUND', 'COMPLAINT_NOT_FOUND');
    res.json({ success: true, data: updated });
  })
);

// --- Live Chat Messages ---
supportRouter.post(
  '/chat/:conversationId',
  requireDatabase,
  optionalAuth,
  validateBody(
    z.object({
      senderName: z.string().min(1).max(100),
      message: z.string().min(1).max(2000),
      ticketId: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const senderType = req.auth
      ? req.auth.role === 'customer'
        ? 'customer'
        : 'staff'
      : 'guest';
    const msg = await ChatMessage.create({
      conversationId: req.params.conversationId,
      ticketId: req.body.ticketId,
      senderType,
      senderId: req.auth?.userId,
      senderName: req.body.senderName,
      message: req.body.message,
    });
    res.status(201).json({ success: true, data: msg });
  })
);

supportRouter.get(
  '/chat/:conversationId',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const messages = await ChatMessage.find({ conversationId: req.params.conversationId })
      .sort({ createdAt: 1 })
      .limit(100)
      .lean();
    res.json({ success: true, data: messages });
  })
);

// --- Product Reviews & Moderation (Section 79) ---
supportRouter.get(
  '/reviews/product/:productId',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const reviews = await ProductReview.find({
      productId: req.params.productId,
      status: 'approved',
    })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    res.json({ success: true, data: reviews });
  })
);

supportRouter.post(
  '/reviews',
  createRateLimiter('review'),
  requireDatabase,
  optionalAuth,
  validateBody(
    z.object({
      productId: z.string(),
      orderNumber: z.string().optional(),
      reviewerName: z.string().min(2).max(100),
      rating: z.number().int().min(1).max(5),
      title: z.string().max(150).optional(),
      comment: z.string().min(3).max(2000),
      images: z.array(z.string().url()).max(5).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    let verifiedPurchase = false;
    let orderId: Types.ObjectId | undefined;
    if (req.body.orderNumber) {
      const deliveredOrder = await Order.findOne({
        orderNumber: req.body.orderNumber,
        status: 'delivered',
        'items.productId': req.body.productId,
      }).select('_id');
      if (deliveredOrder) {
        verifiedPurchase = true;
        orderId = deliveredOrder._id as Types.ObjectId;
      }
    }

    const review = await ProductReview.create({
      productId: req.body.productId,
      userId: req.auth?.userId,
      orderId,
      reviewerName: req.body.reviewerName,
      rating: req.body.rating,
      title: req.body.title,
      comment: req.body.comment,
      images: req.body.images || [],
      verifiedPurchase,
      status: 'pending',
    });

    res.status(201).json({ success: true, data: review });
  })
);

supportRouter.post(
  '/reviews/:id/report',
  requireDatabase,
  asyncHandler(async (req, res) => {
    await ProductReview.updateOne({ _id: req.params.id }, { $inc: { reportCount: 1 } });
    res.json({ success: true, message: 'Review reported for moderation' });
  })
);

supportRouter.patch(
  '/admin/reviews/:id/moderate',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.REVIEWS_MODERATE),
  validateBody(
    z.object({
      status: z.enum(['approved', 'rejected', 'pending']),
      adminResponse: z.string().optional(),
      isSuspicious: z.boolean().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const update: Record<string, unknown> = {
      status: req.body.status,
      ...(req.body.isSuspicious !== undefined ? { isSuspicious: req.body.isSuspicious } : {}),
    };
    if (req.body.adminResponse) {
      update.adminResponse = {
        message: req.body.adminResponse,
        respondedBy: req.auth!.userId,
        respondedAt: new Date(),
      };
    }

    const review = await ProductReview.findByIdAndUpdate(req.params.id, { $set: update }, { new: true });
    if (!review) throw new AppError(404, 'NOT_FOUND', 'REVIEW_NOT_FOUND');

    // Recompute product aggregate rating
    const stats = await ProductReview.aggregate([
      { $match: { productId: review.productId, status: 'approved' } },
      { $group: { _id: '$productId', avg: { $avg: '$rating' }, count: { $sum: 1 } } },
    ]);
    await Product.updateOne(
      { _id: review.productId },
      {
        $set: {
          ratingAverage: Math.round((stats[0]?.avg || 0) * 10) / 10,
          ratingCount: stats[0]?.count || 0,
        },
      }
    );

    res.json({ success: true, data: review });
  })
);
