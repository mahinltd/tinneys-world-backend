import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { env } from '../../config/env';
import { ALL_ROLES, PERMISSIONS, STAFF_ROLES } from '../../config/roles';
import { getAiHealth } from '../../infrastructure/ai/geminiClient';
import { getMongoHealth } from '../../infrastructure/database/mongo';
import { getResendHealth } from '../../infrastructure/email/resendClient';
import { getFirebaseHealth } from '../../infrastructure/push/firebasePush';
import { getWorkerStats, runLogRetentionRenewal } from '../../infrastructure/queue/worker';
import { cacheInvalidatePrefix, getRedisHealth } from '../../infrastructure/redis/client';
import { getStorageHealth } from '../../infrastructure/storage/storageAdapter';
import {
  requireAuth,
  requirePermission,
  requireSensitiveActionConfirmation,
  requireSuperAdmin,
} from '../../middleware/auth';
import { AppError, asyncHandler } from '../../middleware/errorHandler';
import { requireDatabase, validateBody } from '../../middleware/validate';
import { Cart } from '../../models/CartWishlistAlert';
import { Category } from '../../models/Category';
import { SiteConfig } from '../../models/Cms';
import { AuditLog, ExpenseEntry, SearchHistory, SmsLog, WebhookEndpoint } from '../../models/Communication';
import { CourierConfig } from '../../models/Courier';
import { StockMovement } from '../../models/Inventory';
import {
  ApprovalRequest,
  BackupSnapshot,
  Branch,
  SecurityEvent,
  SiteConfigRevision,
  StaffTask,
} from '../../models/Operations';
import { Order, ReturnRequest } from '../../models/Order';
import { PaymentConfig } from '../../models/Payment';
import { Product } from '../../models/Product';
import { Role } from '../../models/Role';
import { SupportTicket } from '../../models/Support';
import { User } from '../../models/User';
import { buildCsv } from '../../utils/csv';
import { assertSuperAdminMutableAllowed, generateRandomToken, hashPassword } from '../../utils/security';
import { computeDemandForecast } from '../../utils/skuAndEta';
import { buildPagination } from '../../utils/slug';
import { recordAuditLog, recordSecurityEvent } from '../shared/auditAndNotify';

export const adminRouter = Router();

// --- Dashboard Overview (Section 43) ---
adminRouter.get(
  '/dashboard',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.DASHBOARD_VIEW),
  asyncHandler(async (_req, res) => {
    const [
      totalOrders,
      pendingOrders,
      confirmedOrders,
      cancelledOrders,
      deliveredOrders,
      totalCustomers,
      lowStockProducts,
      salesAgg,
      bestSellingProducts,
    ] = await Promise.all([
      Order.countDocuments(),
      Order.countDocuments({ status: { $in: ['new_order', 'pending_verification'] } }),
      Order.countDocuments({ status: 'confirmed' }),
      Order.countDocuments({ status: 'cancelled' }),
      Order.countDocuments({ status: 'delivered' }),
      User.countDocuments({ role: 'customer', isDeleted: false }),
      Product.find({ $expr: { $lte: ['$stock', '$lowStockThreshold'] }, isActive: true })
        .select('name sku stock lowStockThreshold')
        .limit(20)
        .lean(),
      Order.aggregate([
        { $match: { status: { $ne: 'cancelled' } } },
        {
          $group: {
            _id: null,
            totalSales: { $sum: '$pricing.totalAmount' },
            totalDiscount: { $sum: { $add: ['$pricing.offerDiscount', '$pricing.couponDiscount'] } },
            totalDeliveryFee: { $sum: '$pricing.deliveryCharge' },
          },
        },
      ]),
      Product.find({ isActive: true }).sort({ soldCount: -1 }).select('name sku soldCount regularPrice').limit(10).lean(),
    ]);

    res.json({
      success: true,
      data: {
        totalSales: salesAgg[0]?.totalSales || 0,
        totalDiscount: salesAgg[0]?.totalDiscount || 0,
        totalDeliveryFee: salesAgg[0]?.totalDeliveryFee || 0,
        totalOrders,
        pendingOrders,
        confirmedOrders,
        cancelledOrders,
        deliveredOrders,
        totalCustomers,
        lowStockProducts,
        bestSellingProducts,
      },
    });
  })
);

// --- Financial, Tax & P&L Reports (Sections 80-81) ---
adminRouter.get(
  '/reports/financial',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.REPORTS_FINANCIAL),
  asyncHandler(async (req, res) => {
    const from = req.query.from ? new Date(String(req.query.from)) : new Date(Date.now() - 30 * 86400_000);
    const to = req.query.to ? new Date(String(req.query.to)) : new Date();

    const [ordersAgg, expensesAgg] = await Promise.all([
      Order.aggregate([
        { $match: { createdAt: { $gte: from, $lte: to }, status: { $nin: ['cancelled'] } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
            ordersCount: { $sum: 1 },
            revenue: { $sum: '$pricing.totalAmount' },
            taxCollected: { $sum: '$pricing.taxAmount' },
            deliveryCollected: { $sum: '$pricing.deliveryCharge' },
            refundedCount: { $sum: { $cond: [{ $eq: ['$status', 'refunded'] }, 1, 0] } },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      ExpenseEntry.aggregate([
        { $match: { date: { $gte: from, $lte: to } } },
        { $group: { _id: '$category', total: { $sum: '$amount' } } },
      ]),
    ]);

    const totalRevenue = ordersAgg.reduce((s, d) => s + d.revenue, 0);
    const totalTax = ordersAgg.reduce((s, d) => s + d.taxCollected, 0);
    const totalExpenses = expensesAgg.reduce((s, e) => s + e.total, 0);

    res.json({
      success: true,
      data: {
        range: { from, to },
        summary: {
          totalRevenue,
          totalTax,
          totalExpenses,
          netOperatingEstimate: totalRevenue - totalTax - totalExpenses,
        },
        dailySales: ordersAgg,
        expensesByCategory: expensesAgg,
      },
    });
  })
);

adminRouter.get(
  '/reports/products',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.REPORTS_FINANCIAL),
  asyncHandler(async (req, res) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 25)));
    const productsReport = await Order.aggregate([
      { $match: { status: { $nin: ['cancelled', 'returned', 'refunded'] } } },
      { $unwind: '$items' },
      {
        $group: {
          _id: '$items.productId',
          sku: { $first: '$items.sku' },
          name: { $first: '$items.name' },
          unitsSold: { $sum: '$items.quantity' },
          revenue: { $sum: '$items.lineTotal' },
          cogs: { $sum: { $multiply: [{ $ifNull: ['$items.costPrice', 0] }, '$items.quantity'] } },
        },
      },
      {
        $addFields: {
          grossProfit: { $subtract: ['$revenue', '$cogs'] },
          marginPercent: {
            $cond: [
              { $gt: ['$revenue', 0] },
              { $round: [{ $multiply: [{ $divide: [{ $subtract: ['$revenue', '$cogs'] }, '$revenue'] }, 100] }, 1] },
              0,
            ],
          },
        },
      },
      { $sort: { revenue: -1 } },
      { $limit: limit },
    ]);

    res.json({ success: true, data: productsReport });
  })
);

adminRouter.get(
  '/reports/customers',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.REPORTS_VIEW),
  asyncHandler(async (_req, res) => {
    const [segments, topCustomers, repeatAgg] = await Promise.all([
      User.aggregate([
        { $match: { role: 'customer', isDeleted: false } },
        {
          $group: {
            _id: '$segment',
            customersCount: { $sum: 1 },
            totalLifetimeSpent: { $sum: '$orderStats.totalSpent' },
          },
        },
      ]),
      User.find({ role: 'customer', isDeleted: false })
        .sort({ 'orderStats.totalSpent': -1 })
        .select('name email mobile segment loyaltyPoints membershipLevel orderStats')
        .limit(20)
        .lean(),
      Order.aggregate([
        { $match: { status: { $ne: 'cancelled' } } },
        { $group: { _id: '$customer.mobile', ordersCount: { $sum: 1 } } },
        {
          $group: {
            _id: null,
            uniqueBuyers: { $sum: 1 },
            repeatBuyers: { $sum: { $cond: [{ $gt: ['$ordersCount', 1] }, 1, 0] } },
          },
        },
      ]),
    ]);

    const buyers = repeatAgg[0] || { uniqueBuyers: 0, repeatBuyers: 0 };
    const repeatBuyerRatePercent =
      buyers.uniqueBuyers > 0 ? Math.round((buyers.repeatBuyers / buyers.uniqueBuyers) * 1000) / 10 : 0;

    res.json({
      success: true,
      data: {
        uniqueBuyers: buyers.uniqueBuyers,
        repeatBuyers: buyers.repeatBuyers,
        repeatBuyerRatePercent,
        segments,
        topCustomers,
      },
    });
  })
);

adminRouter.post(
  '/expenses',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.REPORTS_FINANCIAL),
  validateBody(
    z.object({
      title: z.string().min(2),
      category: z.enum(['marketing', 'courier', 'salary', 'rent', 'utilities', 'inventory', 'other']),
      amount: z.number().min(0),
      date: z.string().optional(),
      notes: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const entry = await ExpenseEntry.create({
      ...req.body,
      date: req.body.date ? new Date(req.body.date) : new Date(),
      recordedBy: req.auth!.userId,
    });
    res.status(201).json({ success: true, data: entry });
  })
);

// --- Staff & Admin Management (Sections 62-64) ---
adminRouter.get(
  '/staff',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.STAFF_READ),
  asyncHandler(async (_req, res) => {
    const staff = await User.find({ role: { $in: STAFF_ROLES }, isDeleted: false })
      .select('-passwordHash -mfaSecretEncrypted')
      .sort({ createdAt: -1 })
      .lean();
    res.json({ success: true, data: staff });
  })
);

const createStaffSchema = z.object({
  name: z.string().min(2).max(120),
  email: z.string().email(),
  mobile: z.string().min(10).max(20).optional(),
  password: z.string().min(8).max(128),
  role: z.enum(STAFF_ROLES as unknown as [string, ...string[]]),
  permissions: z.array(z.string()).optional(),
  allowedAdminIps: z.array(z.string()).optional(),
  branchId: z.string().optional(),
});

adminRouter.post(
  '/staff',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.STAFF_MANAGE),
  validateBody(createStaffSchema),
  asyncHandler(async (req, res) => {
    if (req.body.role === 'super_admin') {
      throw new AppError(403, 'SUPER_ADMIN_PROTECTED', 'CANNOT_CREATE_SUPER_ADMIN_VIA_API');
    }
    if (req.body.role === 'admin' && req.auth!.role !== 'super_admin') {
      throw new AppError(403, 'FORBIDDEN', 'ONLY_SUPER_ADMIN_CREATES_ADMINS');
    }

    const staff = await User.create({
      name: req.body.name,
      email: req.body.email.toLowerCase(),
      mobile: req.body.mobile,
      passwordHash: hashPassword(req.body.password),
      role: req.body.role,
      permissions: req.body.permissions || [],
      allowedAdminIps: req.body.allowedAdminIps || [],
      branchId: req.body.branchId,
      isProtectedSuperAdmin: false,
      referralCode: `STF-${generateRandomToken(3).toUpperCase()}`,
    });

    await recordAuditLog({
      req,
      action: 'staff_created',
      resource: 'user',
      resourceId: String(staff._id),
      after: { email: staff.email, role: staff.role },
    });

    res.status(201).json({
      success: true,
      data: { id: staff._id, name: staff.name, email: staff.email, role: staff.role },
    });
  })
);

adminRouter.patch(
  '/staff/:id',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.STAFF_MANAGE),
  validateBody(
    z.object({
      name: z.string().min(2).optional(),
      role: z.enum(ALL_ROLES as unknown as [string, ...string[]]).optional(),
      permissions: z.array(z.string()).optional(),
      isActive: z.boolean().optional(),
      allowedAdminIps: z.array(z.string()).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const target = await User.findById(req.params.id);
    if (!target) throw new AppError(404, 'NOT_FOUND', 'STAFF_NOT_FOUND');

    const guard = assertSuperAdminMutableAllowed(target);
    if (!guard.allowed) {
      await recordAuditLog({
        req,
        action: 'blocked_super_admin_modification_attempt',
        resource: 'user',
        resourceId: String(target._id),
      });
      throw new AppError(403, 'SUPER_ADMIN_PROTECTED', 'SUPER_ADMIN_PROTECTED');
    }

    if (req.body.role === 'super_admin') {
      throw new AppError(403, 'SUPER_ADMIN_PROTECTED', 'CANNOT_PROMOTE_TO_SUPER_ADMIN');
    }

    const before = { role: target.role, permissions: target.permissions, isActive: target.isActive };
    Object.assign(target, req.body);
    await target.save();

    await recordAuditLog({
      req,
      action: 'staff_updated',
      resource: 'user',
      resourceId: String(target._id),
      before,
      after: req.body,
    });

    res.json({ success: true, data: target });
  })
);

adminRouter.delete(
  '/staff/:id',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.STAFF_MANAGE),
  asyncHandler(async (req, res) => {
    const target = await User.findById(req.params.id);
    if (!target) throw new AppError(404, 'NOT_FOUND', 'STAFF_NOT_FOUND');

    const guard = assertSuperAdminMutableAllowed(target);
    if (!guard.allowed) {
      await recordAuditLog({
        req,
        action: 'blocked_super_admin_deletion_attempt',
        resource: 'user',
        resourceId: String(target._id),
      });
      throw new AppError(403, 'SUPER_ADMIN_PROTECTED', 'SUPER_ADMIN_PROTECTED');
    }

    await User.deleteOne({ _id: target._id });
    await recordAuditLog({
      req,
      action: 'staff_deleted',
      resource: 'user',
      resourceId: String(target._id),
    });

    res.json({ success: true, message: 'Staff account removed' });
  })
);

// --- RBAC Roles Management ---
adminRouter.get(
  '/roles',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.STAFF_READ),
  asyncHandler(async (_req, res) => {
    const roles = await Role.find().sort({ slug: 1 }).lean();
    res.json({ success: true, data: roles });
  })
);

adminRouter.put(
  '/roles/:slug',
  requireDatabase,
  requireAuth,
  requireSuperAdmin,
  validateBody(
    z.object({
      name: z.object({ bn: z.string(), en: z.string() }).optional(),
      description: z.string().optional(),
      permissions: z.array(z.string()),
    })
  ),
  asyncHandler(async (req, res) => {
    if (req.params.slug === 'super_admin') {
      throw new AppError(403, 'SUPER_ADMIN_PROTECTED', 'SUPER_ADMIN_ROLE_IMMUTABLE');
    }
    const role = await Role.findOneAndUpdate(
      { slug: req.params.slug },
      { $set: req.body },
      { new: true, upsert: true }
    );
    await recordAuditLog({
      req,
      action: 'role_permissions_updated',
      resource: 'role',
      resourceId: req.params.slug,
      after: req.body,
    });
    res.json({ success: true, data: role });
  })
);

// --- System Configuration & Rate Limits (Section 76) ---
adminRouter.get(
  '/system-config',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SYSTEM_CONFIG),
  asyncHandler(async (_req, res) => {
    const cfg = await SiteConfig.findOne({ key: 'default' }).lean();
    res.json({ success: true, data: cfg });
  })
);

adminRouter.patch(
  '/system-config/rate-limits',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SECURITY_MANAGE),
  validateBody(z.record(z.string(), z.number().int().min(1).max(10000))),
  asyncHandler(async (req, res) => {
    const cfg = await SiteConfig.findOneAndUpdate(
      { key: 'default' },
      { $set: { rateLimits: req.body } },
      { new: true }
    );
    await cacheInvalidatePrefix('config:rate_limits');
    await recordAuditLog({
      req,
      action: 'rate_limits_updated',
      resource: 'site_config',
      after: req.body,
    });
    res.json({ success: true, data: cfg?.rateLimits });
  })
);

// --- Audit Logs, SMS Logs & Manual Log Retention Renewal ---
adminRouter.get(
  '/audit-logs',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.AUDIT_READ),
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = buildPagination(req.query.page, req.query.limit);
    const filter: Record<string, unknown> = {};
    if (req.query.resource) filter.resource = String(req.query.resource);
    if (req.query.action) filter.action = String(req.query.action);

    const [logs, total] = await Promise.all([
      AuditLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      AuditLog.countDocuments(filter),
    ]);
    res.json({ success: true, data: logs, pagination: { page, limit, total } });
  })
);

adminRouter.get(
  '/sms-logs',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.AUDIT_READ),
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = buildPagination(req.query.page, req.query.limit);
    const [logs, total] = await Promise.all([
      SmsLog.find().sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      SmsLog.countDocuments(),
    ]);
    res.json({ success: true, data: logs, pagination: { page, limit, total } });
  })
);

adminRouter.post(
  '/logs/renew-now',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SECURITY_MANAGE),
  asyncHandler(async (req, res) => {
    const result = await runLogRetentionRenewal();
    await recordAuditLog({
      req,
      action: 'manual_log_ttl_renewal',
      resource: 'logs',
      after: result,
    });
    res.json({ success: true, data: result });
  })
);

// --- Disaster Recovery / Automated Backup Export (Section 70) ---
adminRouter.get(
  '/backup/export',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.BACKUP_MANAGE),
  asyncHandler(async (req, res) => {
    const [siteConfig, roles, productsCount, ordersCount, usersCount] = await Promise.all([
      SiteConfig.findOne({ key: 'default' }).lean(),
      Role.find().lean(),
      Product.countDocuments(),
      Order.countDocuments(),
      User.countDocuments(),
    ]);

    if (req.query.save === 'true' && req.auth?.userId) {
      const snapshotCode = `BKP-${Date.now()}-${generateRandomToken(2).toUpperCase()}`;
      await BackupSnapshot.create({
        snapshotCode,
        createdBy: req.auth.userId,
        siteConfig: (siteConfig || {}) as Record<string, unknown>,
        roles: roles as unknown as Array<Record<string, unknown>>,
        counts: { productsCount, ordersCount, usersCount },
      });
    }

    await recordAuditLog({
      req,
      action: 'backup_snapshot_exported',
      resource: 'backup',
    });

    res.json({
      success: true,
      exportedAt: new Date().toISOString(),
      counts: { productsCount, ordersCount, usersCount },
      snapshot: { siteConfig, roles },
    });
  })
);

adminRouter.get(
  '/backup/snapshots',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.BACKUP_MANAGE),
  asyncHandler(async (_req, res) => {
    const snapshots = await BackupSnapshot.find()
      .select('snapshotCode createdBy counts createdAt')
      .sort({ createdAt: -1 })
      .limit(30)
      .lean();
    res.json({ success: true, data: snapshots });
  })
);

adminRouter.post(
  '/backup/snapshots',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.BACKUP_MANAGE),
  asyncHandler(async (req, res) => {
    const [siteConfig, roles, productsCount, ordersCount, usersCount] = await Promise.all([
      SiteConfig.findOne({ key: 'default' }).lean(),
      Role.find().lean(),
      Product.countDocuments(),
      Order.countDocuments(),
      User.countDocuments(),
    ]);
    const snapshotCode = `BKP-${Date.now()}-${generateRandomToken(2).toUpperCase()}`;
    const saved = await BackupSnapshot.create({
      snapshotCode,
      createdBy: req.auth!.userId,
      siteConfig: (siteConfig || {}) as Record<string, unknown>,
      roles: roles as unknown as Array<Record<string, unknown>>,
      counts: { productsCount, ordersCount, usersCount },
    });
    await recordAuditLog({ req, action: 'backup_snapshot_saved', resource: 'backup', resourceId: snapshotCode });
    res.status(201).json({ success: true, data: { snapshotCode: saved.snapshotCode, counts: saved.counts, createdAt: saved.createdAt } });
  })
);

adminRouter.post(
  '/backup/restore/:snapshotCode',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.BACKUP_MANAGE),
  requireSensitiveActionConfirmation('backup_restore'),
  asyncHandler(async (req, res) => {
    const snapshot = await BackupSnapshot.findOne({ snapshotCode: req.params.snapshotCode }).lean();
    if (!snapshot) throw new AppError(404, 'Backup snapshot not found', 'SNAPSHOT_NOT_FOUND');

    const cfgData = { ...snapshot.siteConfig } as Record<string, unknown>;
    delete cfgData._id;
    delete cfgData.key;

    await SiteConfig.findOneAndUpdate({ key: 'default' }, { $set: cfgData }, { upsert: true });
    await cacheInvalidatePrefix('cms:');
    await cacheInvalidatePrefix('config:');
    await recordAuditLog({
      req,
      action: 'backup_restored',
      resource: 'backup',
      resourceId: snapshot.snapshotCode,
    });

    res.json({ success: true, message: 'Site configuration restored from backup snapshot', snapshotCode: snapshot.snapshotCode });
  })
);

// --- 117 & 153. Multi-Person Approval Workflow (Self-approval forbidden) ---
adminRouter.get(
  '/approvals',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.DASHBOARD_VIEW),
  asyncHandler(async (req, res) => {
    const filter: Record<string, unknown> = {};
    if (req.query.status) filter.status = String(req.query.status);
    if (req.query.actionType) filter.actionType = String(req.query.actionType);

    const list = await ApprovalRequest.find(filter)
      .populate('requestedBy', 'name email role')
      .populate('decidedBy', 'name email role')
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    res.json({ success: true, data: list });
  })
);

adminRouter.post(
  '/approvals',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.DASHBOARD_VIEW),
  validateBody(
    z.object({
      actionType: z.enum(['stock_adjustment', 'large_discount', 'refund', 'price_change']),
      resourceType: z.string().min(2).max(60),
      resourceId: z.string().min(1).max(100),
      payload: z.record(z.string(), z.unknown()),
      reason: z.string().min(3).max(500),
    })
  ),
  asyncHandler(async (req, res) => {
    const requestCode = `APR-${Date.now()}-${generateRandomToken(2).toUpperCase()}`;
    const created = await ApprovalRequest.create({
      requestCode,
      actionType: req.body.actionType,
      resourceType: req.body.resourceType,
      resourceId: req.body.resourceId,
      payload: req.body.payload,
      reason: req.body.reason,
      requestedBy: req.auth!.userId,
    });
    await recordAuditLog({
      req,
      action: 'approval_requested',
      resource: 'approval_request',
      resourceId: created.requestCode,
      after: req.body,
    });
    res.status(201).json({ success: true, data: created });
  })
);

adminRouter.post(
  '/approvals/:id/decide',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.APPROVALS_DECIDE),
  validateBody(
    z.object({
      decision: z.enum(['approved', 'rejected']),
      decisionNote: z.string().max(400).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const approval = await ApprovalRequest.findById(req.params.id);
    if (!approval) throw new AppError(404, 'Approval request not found', 'APPROVAL_NOT_FOUND');
    if (approval.status !== 'pending') {
      throw new AppError(400, 'Approval request already decided', 'APPROVAL_ALREADY_DECIDED');
    }
    if (String(approval.requestedBy) === req.auth!.userId) {
      throw new AppError(403, 'Requester cannot approve or reject their own request.', 'SELF_APPROVAL_FORBIDDEN');
    }

    approval.decidedBy = new mongoose.Types.ObjectId(req.auth!.userId);
    approval.decisionNote = req.body.decisionNote;
    approval.decidedAt = new Date();

    if (req.body.decision === 'rejected') {
      approval.status = 'rejected';
      await approval.save();
      await recordAuditLog({ req, action: 'approval_rejected', resource: 'approval_request', resourceId: approval.requestCode });
      return res.json({ success: true, data: approval });
    }

    // Execute approved operation
    const payload = approval.payload || {};
    if (approval.actionType === 'stock_adjustment') {
      const delta = Number(payload.quantityDelta || 0);
      const product = await Product.findById(approval.resourceId);
      if (!product) throw new AppError(404, 'Product not found for stock adjustment', 'PRODUCT_NOT_FOUND');
      const prev = product.stock;
      const next = Math.max(0, prev + delta);
      product.stock = next;
      await product.save();
      await StockMovement.create({
        productId: product._id,
        sku: product.sku,
        type: 'manual_adjustment',
        quantityDelta: delta,
        previousStock: prev,
        newStock: next,
        referenceType: 'approval_request',
        referenceId: approval.requestCode,
        note: `Approved: ${approval.reason}`,
        actorId: req.auth!.userId,
      });
    } else if (approval.actionType === 'price_change') {
      const updateFields: Record<string, unknown> = {};
      if (typeof payload.regularPrice === 'number') updateFields.regularPrice = payload.regularPrice;
      if (typeof payload.discountPrice === 'number') updateFields.discountPrice = payload.discountPrice;
      await Product.updateOne({ _id: approval.resourceId }, { $set: updateFields });
    } else if (approval.actionType === 'refund') {
      await Order.updateOne(
        { orderNumber: approval.resourceId },
        {
          $set: { status: 'refunded', 'payment.status': 'refunded' },
          $push: {
            statusHistory: {
              status: 'refunded',
              note: `Approved via ${approval.requestCode}`,
              changedBy: req.auth!.userId,
              changedAt: new Date(),
            },
          },
        }
      );
    }

    approval.status = 'executed';
    approval.executedAt = new Date();
    await approval.save();

    await recordAuditLog({
      req,
      action: 'approval_executed',
      resource: 'approval_request',
      resourceId: approval.requestCode,
    });
    res.json({ success: true, data: approval });
  })
);

// --- 155. Staff Task Management ---
adminRouter.get(
  '/tasks',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.DASHBOARD_VIEW),
  asyncHandler(async (req, res) => {
    const filter: Record<string, unknown> = {};
    if (req.query.mine === 'true') filter.assignedTo = req.auth!.userId;
    else if (req.query.assignedTo) filter.assignedTo = String(req.query.assignedTo);
    if (req.query.status) filter.status = String(req.query.status);
    if (req.query.priority) filter.priority = String(req.query.priority);

    const tasks = await StaffTask.find(filter)
      .populate('assignedTo', 'name email role')
      .populate('createdBy', 'name email role')
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    res.json({ success: true, data: tasks });
  })
);

adminRouter.post(
  '/tasks',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.TASKS_MANAGE),
  validateBody(
    z.object({
      title: z.string().min(2).max(200),
      description: z.string().max(1000).optional(),
      assignedTo: z.string().min(1),
      relatedOrderNumber: z.string().optional(),
      priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
      dueDate: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const task = await StaffTask.create({
      ...req.body,
      dueDate: req.body.dueDate ? new Date(req.body.dueDate) : undefined,
      createdBy: req.auth!.userId,
    });
    res.status(201).json({ success: true, data: task });
  })
);

adminRouter.patch(
  '/tasks/:id',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.TASKS_MANAGE),
  validateBody(
    z.object({
      status: z.enum(['todo', 'in_progress', 'completed', 'cancelled']).optional(),
      priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
      description: z.string().max(1000).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const update: Record<string, unknown> = { ...req.body };
    if (req.body.status === 'completed') {
      update.completedAt = new Date();
    }
    const task = await StaffTask.findByIdAndUpdate(req.params.id, { $set: update }, { new: true });
    if (!task) throw new AppError(404, 'Task not found', 'TASK_NOT_FOUND');
    res.json({ success: true, data: task });
  })
);

// --- 156. Staff Performance Report ---
adminRouter.get(
  '/reports/staff-performance',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.REPORTS_VIEW),
  asyncHandler(async (_req, res) => {
    const [staffUsers, verifiedOrdersAgg, tasksAgg, ticketsAgg] = await Promise.all([
      User.find({ role: { $in: STAFF_ROLES }, isDeleted: false })
        .select('name email role lastLoginAt')
        .lean(),
      Order.aggregate([
        { $match: { 'manualVerification.verifiedBy': { $exists: true } } },
        {
          $group: {
            _id: '$manualVerification.verifiedBy',
            ordersVerified: { $sum: 1 },
            verifiedOrderValue: { $sum: '$pricing.totalAmount' },
          },
        },
      ]),
      StaffTask.aggregate([
        {
          $group: {
            _id: '$assignedTo',
            totalTasks: { $sum: 1 },
            completedTasks: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } },
          },
        },
      ]),
      SupportTicket.aggregate([
        { $match: { assignedStaffId: { $exists: true } } },
        {
          $group: {
            _id: '$assignedStaffId',
            totalTickets: { $sum: 1 },
            resolvedTickets: { $sum: { $cond: [{ $in: ['$status', ['resolved', 'closed']] }, 1, 0] } },
          },
        },
      ]),
    ]);

    const orderMap = new Map(verifiedOrdersAgg.map((r) => [String(r._id), r]));
    const taskMap = new Map(tasksAgg.map((r) => [String(r._id), r]));
    const ticketMap = new Map(ticketsAgg.map((r) => [String(r._id), r]));

    const report = staffUsers.map((u) => {
      const id = String(u._id);
      const o = orderMap.get(id) || { ordersVerified: 0, verifiedOrderValue: 0 };
      const t = taskMap.get(id) || { totalTasks: 0, completedTasks: 0 };
      const tk = ticketMap.get(id) || { totalTickets: 0, resolvedTickets: 0 };
      return {
        staffId: u._id,
        name: u.name,
        email: u.email,
        role: u.role,
        lastLoginAt: u.lastLoginAt,
        ordersVerified: o.ordersVerified,
        verifiedOrderValue: o.verifiedOrderValue,
        totalTasks: t.totalTasks,
        completedTasks: t.completedTasks,
        totalTickets: tk.totalTickets,
        resolvedTickets: tk.resolvedTickets,
      };
    });

    res.json({ success: true, data: report });
  })
);

// --- 157 & 158. Multi-Branch Operations ---
adminRouter.get(
  '/branches',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.BRANCHES_MANAGE),
  asyncHandler(async (_req, res) => {
    const branches = await Branch.find()
      .populate('managerId', 'name email')
      .populate('warehouseId', 'name code')
      .sort({ name: 1 })
      .lean();
    res.json({ success: true, data: branches });
  })
);

adminRouter.post(
  '/branches',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.BRANCHES_MANAGE),
  validateBody(
    z.object({
      name: z.string().min(2).max(120),
      code: z.string().min(2).max(30),
      division: z.string().min(2),
      district: z.string().min(2),
      address: z.string().min(4),
      phone: z.string().optional(),
      managerId: z.string().optional(),
      warehouseId: z.string().optional(),
      isActive: z.boolean().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const branch = await Branch.create({
      ...req.body,
      code: req.body.code.trim().toUpperCase(),
    });
    res.status(201).json({ success: true, data: branch });
  })
);

adminRouter.patch(
  '/branches/:id',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.BRANCHES_MANAGE),
  asyncHandler(async (req, res) => {
    const updated = await Branch.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true });
    if (!updated) throw new AppError(404, 'Branch not found', 'BRANCH_NOT_FOUND');
    res.json({ success: true, data: updated });
  })
);

adminRouter.get(
  '/branches/summary',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.BRANCHES_MANAGE),
  asyncHandler(async (_req, res) => {
    const [branches, ordersAgg] = await Promise.all([
      Branch.find().lean(),
      Order.aggregate([
        { $match: { branchId: { $exists: true }, status: { $ne: 'cancelled' } } },
        {
          $group: {
            _id: '$branchId',
            ordersCount: { $sum: 1 },
            revenue: { $sum: '$pricing.totalAmount' },
          },
        },
      ]),
    ]);
    const statsMap = new Map(ordersAgg.map((r) => [String(r._id), r]));
    res.json({
      success: true,
      data: branches.map((b) => ({
        ...b,
        ordersCount: statsMap.get(String(b._id))?.ordersCount || 0,
        revenue: statsMap.get(String(b._id))?.revenue || 0,
      })),
    });
  })
);

// --- 162, 165-170. Advanced Analytics & Custom Reports ---
adminRouter.get(
  '/reports/categories',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.REPORTS_VIEW),
  asyncHandler(async (_req, res) => {
    const [salesByProduct, products, categories] = await Promise.all([
      Order.aggregate([
        { $match: { status: { $nin: ['cancelled', 'returned', 'refunded'] } } },
        { $unwind: '$items' },
        {
          $group: {
            _id: '$items.productId',
            unitsSold: { $sum: '$items.quantity' },
            revenue: { $sum: '$items.lineTotal' },
          },
        },
      ]),
      Product.find().select('_id categoryId').lean(),
      Category.find().select('_id name slug').lean(),
    ]);

    const prodCatMap = new Map(products.map((p) => [String(p._id), String(p.categoryId)]));
    const catMetaMap = new Map(categories.map((c) => [String(c._id), c]));
    const aggMap = new Map<string, { categoryId: string; name: unknown; slug?: string; unitsSold: number; revenue: number }>();

    for (const row of salesByProduct) {
      const catId = prodCatMap.get(String(row._id)) || 'uncategorized';
      const meta = catMetaMap.get(catId);
      const entry = aggMap.get(catId) || {
        categoryId: catId,
        name: meta?.name || { bn: 'অন্যান্য', en: 'Other' },
        slug: meta?.slug,
        unitsSold: 0,
        revenue: 0,
      };
      entry.unitsSold += row.unitsSold;
      entry.revenue += row.revenue;
      aggMap.set(catId, entry);
    }

    const sorted = [...aggMap.values()].sort((a, b) => b.revenue - a.revenue);
    res.json({ success: true, data: sorted });
  })
);

adminRouter.get(
  '/reports/abandoned-carts',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.REPORTS_VIEW),
  asyncHandler(async (_req, res) => {
    const cutoff = new Date(Date.now() - env.workers.abandonedCartDelayMinutes * 60 * 1000);
    const carts = await Cart.find({
      'items.0': { $exists: true },
      lastActivityAt: { $lte: cutoff },
    })
      .sort({ lastActivityAt: -1 })
      .limit(100)
      .lean();

    const productIds = [...new Set(carts.flatMap((c) => c.items.map((i) => String(i.productId))))];
    const products = await Product.find({ _id: { $in: productIds } })
      .select('regularPrice discountPrice')
      .lean();
    const priceMap = new Map(products.map((p) => [String(p._id), p.discountPrice ?? p.regularPrice]));

    let estimatedTotalValue = 0;
    let remindedCount = 0;
    const itemsSummary = carts.map((c) => {
      if (c.abandonedReminderSentAt) remindedCount++;
      const cartValue = c.items.reduce(
        (sum, item) => sum + (priceMap.get(String(item.productId)) || 0) * item.quantity,
        0
      );
      estimatedTotalValue += cartValue;
      return {
        cartId: c._id,
        itemsCount: c.items.length,
        estimatedValue: cartValue,
        recoveryEmail: c.recoveryEmail,
        recoveryMobile: c.recoveryMobile,
        abandonedReminderSentAt: c.abandonedReminderSentAt,
        lastActivityAt: c.lastActivityAt,
      };
    });

    res.json({
      success: true,
      data: {
        totalAbandonedCarts: carts.length,
        remindedCount,
        estimatedTotalValue,
        carts: itemsSummary,
      },
    });
  })
);

adminRouter.get(
  '/reports/search-keywords',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.REPORTS_VIEW),
  asyncHandler(async (_req, res) => {
    const [topKeywords, zeroResultKeywords] = await Promise.all([
      SearchHistory.aggregate([
        {
          $group: {
            _id: '$normalizedQuery',
            searches: { $sum: 1 },
            avgResults: { $avg: '$resultCount' },
            lastSearchedAt: { $max: '$createdAt' },
          },
        },
        { $sort: { searches: -1 } },
        { $limit: 30 },
      ]),
      SearchHistory.aggregate([
        { $match: { resultCount: 0 } },
        { $group: { _id: '$normalizedQuery', zeroResultCount: { $sum: 1 } } },
        { $sort: { zeroResultCount: -1 } },
        { $limit: 20 },
      ]),
    ]);
    res.json({ success: true, data: { topKeywords, zeroResultKeywords } });
  })
);

adminRouter.get(
  '/reports/demand-forecast',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.REPORTS_VIEW),
  asyncHandler(async (req, res) => {
    const horizonDays = Math.min(90, Math.max(7, Number(req.query.horizonDays || 30)));
    const leadTimeDays = Math.min(60, Math.max(1, Number(req.query.leadTimeDays || 7)));
    const since = new Date(Date.now() - 30 * 86_400_000);

    const [salesAgg, products] = await Promise.all([
      Order.aggregate([
        { $match: { createdAt: { $gte: since }, status: { $ne: 'cancelled' } } },
        { $unwind: '$items' },
        { $group: { _id: '$items.productId', soldLast30Days: { $sum: '$items.quantity' } } },
      ]),
      Product.find({ isActive: true }).select('name sku stock reservedStock lowStockThreshold').limit(200).lean(),
    ]);

    const soldMap = new Map(salesAgg.map((s) => [String(s._id), Number(s.soldLast30Days || 0)]));
    const forecast = products
      .map((p) => {
        const calc = computeDemandForecast({
          soldLast30Days: soldMap.get(String(p._id)) || 0,
          currentStock: p.stock,
          reservedStock: p.reservedStock,
          leadTimeDays,
          horizonDays,
        });
        return {
          productId: p._id,
          sku: p.sku,
          name: p.name,
          currentStock: p.stock,
          reservedStock: p.reservedStock,
          ...calc,
        };
      })
      .sort((a, b) => b.suggestedReorderQty - a.suggestedReorderQty);

    res.json({ success: true, data: { horizonDays, leadTimeDays, items: forecast } });
  })
);

adminRouter.get(
  '/reports/returns-cancellations',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.REPORTS_VIEW),
  asyncHandler(async (_req, res) => {
    const [totalOrders, cancelledOrders, cancellationReasons, returnsByStatus, returnsSummary] = await Promise.all([
      Order.countDocuments(),
      Order.countDocuments({ status: 'cancelled' }),
      Order.aggregate([
        { $match: { status: 'cancelled' } },
        { $group: { _id: { $ifNull: ['$cancellation.reason', 'Not specified'] }, count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      ReturnRequest.aggregate([
        {
          $group: {
            _id: '$status',
            count: { $sum: 1 },
            totalRefundAmount: { $sum: '$refundAmount' },
          },
        },
      ]),
      ReturnRequest.countDocuments(),
    ]);

    res.json({
      success: true,
      data: {
        totalOrders,
        cancelledOrders,
        cancellationRatePercent: totalOrders > 0 ? Math.round((cancelledOrders / totalOrders) * 1000) / 10 : 0,
        totalReturnRequests: returnsSummary,
        returnRatePercent: totalOrders > 0 ? Math.round((returnsSummary / totalOrders) * 1000) / 10 : 0,
        cancellationReasons,
        returnsByStatus,
      },
    });
  })
);

adminRouter.get(
  '/reports/marketing-channels',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.REPORTS_VIEW),
  asyncHandler(async (_req, res) => {
    const channels = await Order.aggregate([
      { $match: { status: { $ne: 'cancelled' } } },
      {
        $group: {
          _id: {
            source: { $ifNull: ['$utm.source', 'direct'] },
            medium: { $ifNull: ['$utm.medium', 'none'] },
            campaign: { $ifNull: ['$utm.campaign', 'none'] },
          },
          ordersCount: { $sum: 1 },
          revenue: { $sum: '$pricing.totalAmount' },
        },
      },
      { $sort: { revenue: -1 } },
    ]);
    res.json({ success: true, data: channels });
  })
);

adminRouter.post(
  '/reports/custom',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.REPORTS_FINANCIAL),
  validateBody(
    z.object({
      from: z.string().optional(),
      to: z.string().optional(),
      status: z.string().optional(),
      paymentMethod: z.string().optional(),
      division: z.string().optional(),
      format: z.enum(['json', 'csv']).default('json'),
    })
  ),
  asyncHandler(async (req, res) => {
    const filter: Record<string, unknown> = {};
    if (req.body.from || req.body.to) {
      const range: Record<string, Date> = {};
      if (req.body.from) range.$gte = new Date(req.body.from);
      if (req.body.to) range.$lte = new Date(req.body.to);
      filter.createdAt = range;
    }
    if (req.body.status) filter.status = req.body.status;
    if (req.body.paymentMethod) filter['payment.method'] = req.body.paymentMethod;
    if (req.body.division) filter['shippingAddress.division'] = req.body.division;

    const orders = await Order.find(filter)
      .sort({ createdAt: -1 })
      .limit(1000)
      .select('orderNumber customer.name customer.mobile shippingAddress.division status payment.method pricing.totalAmount createdAt')
      .lean();

    if (req.body.format === 'csv') {
      const csv = buildCsv(
        ['Order Number', 'Customer', 'Mobile', 'Division', 'Status', 'Payment', 'Total BDT', 'Created At'],
        orders.map((o) => [
          o.orderNumber,
          o.customer.name,
          o.customer.mobile,
          o.shippingAddress.division,
          o.status,
          o.payment.method,
          o.pricing.totalAmount,
          new Date(o.createdAt).toISOString(),
        ])
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="tinneys-custom-report.csv"');
      return res.send(csv);
    }

    const totalRevenue = orders.reduce((s, o) => s + (o.pricing?.totalAmount || 0), 0);
    res.json({
      success: true,
      data: {
        count: orders.length,
        totalRevenue,
        orders,
      },
    });
  })
);

// --- 179. Maintenance Mode Control ---
adminRouter.get(
  '/maintenance-mode',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SYSTEM_CONFIG),
  asyncHandler(async (_req, res) => {
    const cfg = await SiteConfig.findOne({ key: 'default' }).select('maintenanceMode').lean();
    res.json({ success: true, data: cfg?.maintenanceMode || { enabled: false } });
  })
);

adminRouter.put(
  '/maintenance-mode',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SYSTEM_CONFIG),
  validateBody(
    z.object({
      enabled: z.boolean(),
      message: z.object({ bn: z.string(), en: z.string() }).optional(),
      allowedIps: z.array(z.string()).optional(),
      estimatedResumeAt: z.string().optional().nullable(),
    })
  ),
  asyncHandler(async (req, res) => {
    const update: Record<string, unknown> = {
      'maintenanceMode.enabled': req.body.enabled,
    };
    if (req.body.message) update['maintenanceMode.message'] = req.body.message;
    if (req.body.allowedIps) update['maintenanceMode.allowedIps'] = req.body.allowedIps;
    if (req.body.estimatedResumeAt !== undefined) {
      update['maintenanceMode.estimatedResumeAt'] = req.body.estimatedResumeAt
        ? new Date(req.body.estimatedResumeAt)
        : null;
    }

    const cfg = await SiteConfig.findOneAndUpdate(
      { key: 'default' },
      { $set: update },
      { new: true, upsert: true }
    );
    await cacheInvalidatePrefix('cms:maintenance_mode');
    await recordAuditLog({
      req,
      action: req.body.enabled ? 'maintenance_mode_enabled' : 'maintenance_mode_disabled',
      resource: 'site_config',
      after: req.body,
    });
    res.json({ success: true, data: cfg.maintenanceMode });
  })
);

// --- 187 & 189. Security Event Monitoring & Retention Policy ---
adminRouter.get(
  '/security-events',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SECURITY_MANAGE),
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = buildPagination(req.query.page, req.query.limit);
    const filter: Record<string, unknown> = {};
    if (req.query.eventType) filter.eventType = String(req.query.eventType);
    if (req.query.severity) filter.severity = String(req.query.severity);

    const [events, total] = await Promise.all([
      SecurityEvent.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      SecurityEvent.countDocuments(filter),
    ]);
    res.json({ success: true, data: events, pagination: { page, limit, total } });
  })
);

adminRouter.get(
  '/retention-policy',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SECURITY_MANAGE),
  asyncHandler(async (_req, res) => {
    const cfg = await SiteConfig.findOne({ key: 'default' }).select('retentionPolicy').lean();
    res.json({
      success: true,
      data: cfg?.retentionPolicy || {
        auditLogTtlDays: env.logs.auditLogTtlDays,
        smsLogTtlDays: env.logs.smsLogTtlDays,
        notificationTtlDays: env.logs.notificationTtlDays,
        securityEventTtlDays: env.logs.auditLogTtlDays,
      },
    });
  })
);

adminRouter.put(
  '/retention-policy',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SECURITY_MANAGE),
  validateBody(
    z.object({
      auditLogTtlDays: z.number().int().min(1).max(3650).optional(),
      smsLogTtlDays: z.number().int().min(1).max(3650).optional(),
      notificationTtlDays: z.number().int().min(1).max(3650).optional(),
      securityEventTtlDays: z.number().int().min(1).max(3650).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const update: Record<string, number> = {};
    if (req.body.auditLogTtlDays) update['retentionPolicy.auditLogTtlDays'] = req.body.auditLogTtlDays;
    if (req.body.smsLogTtlDays) update['retentionPolicy.smsLogTtlDays'] = req.body.smsLogTtlDays;
    if (req.body.notificationTtlDays) update['retentionPolicy.notificationTtlDays'] = req.body.notificationTtlDays;
    if (req.body.securityEventTtlDays) update['retentionPolicy.securityEventTtlDays'] = req.body.securityEventTtlDays;

    const cfg = await SiteConfig.findOneAndUpdate(
      { key: 'default' },
      { $set: update },
      { new: true, upsert: true }
    );
    await recordAuditLog({ req, action: 'retention_policy_updated', resource: 'site_config', after: req.body });
    res.json({ success: true, data: cfg.retentionPolicy });
  })
);

// --- 190. Site Configuration History & Rollback ---
adminRouter.get(
  '/site-config/history',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SYSTEM_CONFIG),
  asyncHandler(async (_req, res) => {
    const revisions = await SiteConfigRevision.find()
      .populate('changedBy', 'name email role')
      .sort({ version: -1 })
      .limit(30)
      .lean();
    res.json({ success: true, data: revisions });
  })
);

adminRouter.post(
  '/site-config/rollback/:version',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SYSTEM_CONFIG),
  requireSensitiveActionConfirmation('config_rollback'),
  asyncHandler(async (req, res) => {
    const version = Number.parseInt(req.params.version, 10);
    const rev = await SiteConfigRevision.findOne({ version }).lean();
    if (!rev) throw new AppError(404, 'Config revision not found', 'REVISION_NOT_FOUND');

    const current = await SiteConfig.findOne({ key: 'default' }).lean();
    if (current) {
      const lastRev = await SiteConfigRevision.findOne().sort({ version: -1 }).select('version').lean();
      await SiteConfigRevision.create({
        version: (lastRev?.version || 0) + 1,
        snapshot: current as unknown as Record<string, unknown>,
        changedBy: req.auth!.userId,
        note: `Pre-rollback snapshot before restoring v${version}`,
      });
    }

    const restoreData = { ...rev.snapshot } as Record<string, unknown>;
    delete restoreData._id;
    delete restoreData.key;

    const updated = await SiteConfig.findOneAndUpdate(
      { key: 'default' },
      { $set: restoreData },
      { new: true, upsert: true }
    );
    await cacheInvalidatePrefix('cms:');
    await Promise.all([
      recordAuditLog({ req, action: 'site_config_rollback', resource: 'site_config', resourceId: String(version) }),
      recordSecurityEvent({ req, eventType: 'config_rollback', severity: 'medium', details: { restoredVersion: version } }),
    ]);

    res.json({ success: true, message: `Rolled back to version ${version}`, data: updated });
  })
);

// --- 199. Third-Party Integrations Hub ---
adminRouter.get(
  '/integrations-hub',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.SYSTEM_CONFIG),
  asyncHandler(async (_req, res) => {
    const [couriers, payments, webhooksCount, siteConfig] = await Promise.all([
      CourierConfig.find().select('provider displayName isEnabled isDefault lastTestedAt lastTestSuccess').lean(),
      PaymentConfig.find().select('provider displayName isEnabled mode').lean(),
      WebhookEndpoint.countDocuments({ isActive: true }),
      SiteConfig.findOne({ key: 'default' }).select('pixels businessRules.activeStorageProvider').lean(),
    ]);

    const aiHealth = getAiHealth();

    res.json({
      success: true,
      data: {
        couriers,
        payments,
        storage: getStorageHealth(),
        activeStorageProvider: siteConfig?.businessRules?.activeStorageProvider || env.storage.provider,
        emailResend: getResendHealth(),
        firebasePush: getFirebaseHealth(),
        geminiAi: aiHealth,
        multiProviderAi: {
          enabled: aiHealth.multiProviderArchitecture,
          envProvidersConfigured: aiHealth.envProvidersConfigured,
          managementEndpoint: '/api/v1/admin/ai/dashboard',
        },
        googleOAuth: { configured: Boolean(env.googleOAuth.clientId && env.googleOAuth.clientSecret) },
        activeWebhooksCount: webhooksCount,
        pixels: siteConfig?.pixels || {},
      },
    });
  })
);

// --- 200. System Health & Observability Dashboard ---
adminRouter.get(
  '/system-health',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.DASHBOARD_VIEW),
  asyncHandler(async (_req, res) => {
    const mem = process.memoryUsage();
    const last24h = new Date(Date.now() - 86_400_000);
    const [securityEvents24h, pendingApprovals, openTickets] = await Promise.all([
      SecurityEvent.countDocuments({ createdAt: { $gte: last24h } }),
      ApprovalRequest.countDocuments({ status: 'pending' }),
      SupportTicket.countDocuments({ status: { $in: ['open', 'in_progress'] } }),
    ]);

    res.json({
      success: true,
      data: {
        status: 'ok',
        environment: env.nodeEnv,
        nodeVersion: process.version,
        uptimeSeconds: Math.round(process.uptime()),
        memoryMb: {
          rss: Math.round(mem.rss / 1024 / 1024),
          heapUsed: Math.round(mem.heapUsed / 1024 / 1024),
          heapTotal: Math.round(mem.heapTotal / 1024 / 1024),
        },
        infrastructure: {
          mongodb: getMongoHealth(),
          redis: getRedisHealth(),
          storage: getStorageHealth(),
          emailResend: getResendHealth(),
          firebasePush: getFirebaseHealth(),
          geminiAi: getAiHealth(),
          workers: getWorkerStats(),
        },
        operationsSummary: {
          securityEvents24h,
          pendingApprovals,
          openTickets,
        },
      },
    });
  })
);

