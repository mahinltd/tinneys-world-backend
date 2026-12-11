import { Router } from 'express';
import { z } from 'zod';
import { PERMISSIONS } from '../../config/roles';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { AppError, asyncHandler } from '../../middleware/errorHandler';
import { requireDatabase, validateBody } from '../../middleware/validate';
import { Order } from '../../models/Order';
import { CodSettlement, PaymentConfig, PaymentTransaction, type IPaymentConfig } from '../../models/Payment';
import { decryptSecret, encryptSecret, generateRandomToken, verifyHmacSignature } from '../../utils/security';
import { dispatchEventNotification, recordAuditLog } from '../shared/auditAndNotify';

export const paymentsRouter = Router();

const PAYMENT_PROVIDERS: ReadonlyArray<IPaymentConfig['provider']> = [
  'cod',
  'bkash',
  'nagad',
  'rocket',
  'sslcommerz',
  'aamarpay',
];

function parsePaymentProvider(raw: string): IPaymentConfig['provider'] {
  if (!PAYMENT_PROVIDERS.includes(raw as IPaymentConfig['provider'])) {
    throw new AppError(400, 'VALIDATION_ERROR', 'INVALID_PAYMENT_PROVIDER');
  }
  return raw as IPaymentConfig['provider'];
}

// Public enabled payment methods
paymentsRouter.get(
  '/methods',
  requireDatabase,
  asyncHandler(async (_req, res) => {
    const methods = await PaymentConfig.find({ isEnabled: true })
      .select('provider displayName mode')
      .lean();
    res.json({ success: true, data: methods });
  })
);

// Admin Payment Gateway Configuration (Sandbox / Live + Encrypted Secrets)
paymentsRouter.get(
  '/admin/configs',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.PAYMENTS_MANAGE),
  asyncHandler(async (_req, res) => {
    const configs = await PaymentConfig.find().select('-credentialsEncrypted').lean();
    res.json({ success: true, data: configs });
  })
);

paymentsRouter.put(
  '/admin/configs/:provider',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.PAYMENTS_MANAGE),
  validateBody(
    z.object({
      isEnabled: z.boolean().optional(),
      mode: z.enum(['sandbox', 'live']).optional(),
      credentials: z.record(z.string(), z.string()).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const provider = parsePaymentProvider(String(req.params.provider));
    const update: Record<string, unknown> = {};
    if (req.body.isEnabled !== undefined) update.isEnabled = req.body.isEnabled;
    if (req.body.mode) update.mode = req.body.mode;
    if (req.body.credentials) {
      update.credentialsEncrypted = encryptSecret(JSON.stringify(req.body.credentials));
    }

    const cfg = await PaymentConfig.findOneAndUpdate(
      { provider },
      { $set: update },
      { new: true, upsert: true }
    ).select('-credentialsEncrypted');

    await recordAuditLog({
      req,
      action: 'payment_config_updated',
      resource: 'payment_config',
      resourceId: provider,
    });

    res.json({ success: true, data: cfg });
  })
);

// Initiate Payment (Future-ready Gateway Adapter entry)
paymentsRouter.post(
  '/initiate',
  requireDatabase,
  validateBody(
    z.object({
      orderNumber: z.string(),
      provider: z.enum(['cod', 'bkash', 'nagad', 'rocket', 'sslcommerz', 'aamarpay']),
    })
  ),
  asyncHandler(async (req, res) => {
    const order = await Order.findOne({ orderNumber: req.body.orderNumber });
    if (!order) throw new AppError(404, 'NOT_FOUND', 'ORDER_NOT_FOUND');

    const cfg = await PaymentConfig.findOne({ provider: req.body.provider, isEnabled: true });
    if (!cfg) throw new AppError(400, 'VALIDATION_ERROR', 'PAYMENT_METHOD_DISABLED');

    const transactionId = `TXN-${Date.now()}-${generateRandomToken(4).toUpperCase()}`;
    const txn = await PaymentTransaction.create({
      orderId: order._id,
      orderNumber: order.orderNumber,
      provider: req.body.provider,
      transactionId,
      amount: order.pricing.totalAmount,
      currency: order.pricing.currency,
      status: req.body.provider === 'cod' ? 'pending' : 'initiated',
    });

    res.status(201).json({
      success: true,
      data: {
        transactionId: txn.transactionId,
        provider: txn.provider,
        mode: cfg.mode,
        amount: txn.amount,
        status: txn.status,
      },
    });
  })
);

// Payment Gateway Webhook/Callback w/ Mandatory Signature Verification (Section 38)
paymentsRouter.post(
  '/callback/:provider',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const provider = parsePaymentProvider(String(req.params.provider));
    const cfg = await PaymentConfig.findOne({ provider }).lean();
    if (!cfg) throw new AppError(404, 'NOT_FOUND', 'PAYMENT_PROVIDER_NOT_FOUND');

    const creds = cfg.credentialsEncrypted
      ? (JSON.parse(decryptSecret(cfg.credentialsEncrypted) || '{}') as Record<string, string>)
      : {};

    const signatureHeader = String(req.headers['x-payment-signature'] || req.body.signature || '');
    const webhookSecret = creds.webhookSecret || creds.signatureKey || creds.appSecret || '';

    // Mandatory signature check when secret is configured
    const signatureVerified = webhookSecret
      ? verifyHmacSignature(JSON.stringify(req.body), signatureHeader, webhookSecret)
      : false;

    if (webhookSecret && !signatureVerified) {
      throw new AppError(401, 'UNAUTHORIZED', 'INVALID_PAYMENT_SIGNATURE');
    }

    const { transactionId, gatewayTransactionId, status, amount } = req.body as {
      transactionId: string;
      gatewayTransactionId?: string;
      status: 'completed' | 'failed' | 'cancelled';
      amount?: number;
    };

    const txn = await PaymentTransaction.findOne({ transactionId });
    if (!txn) throw new AppError(404, 'NOT_FOUND', 'TRANSACTION_NOT_FOUND');

    // Server-side amount validation
    if (amount !== undefined && Number(amount) < txn.amount) {
      txn.status = 'failed';
      await txn.save();
      throw new AppError(400, 'VALIDATION_ERROR', 'PAYMENT_AMOUNT_MISMATCH');
    }

    txn.status = status;
    txn.gatewayTransactionId = gatewayTransactionId;
    txn.signatureVerified = signatureVerified;
    txn.rawCallbackPayload = req.body;
    await txn.save();

    if (status === 'completed') {
      const order = await Order.findByIdAndUpdate(
        txn.orderId,
        {
          $set: {
            'payment.status': 'paid',
            'payment.paidAmount': txn.amount,
            'payment.transactionId': txn.transactionId,
          },
        },
        { new: true }
      );
      if (order) {
        dispatchEventNotification({
          eventKey: 'payment_received',
          userId: order.userId ? String(order.userId) : undefined,
          email: order.customer.email,
          mobile: order.customer.mobile,
          vars: { amount: txn.amount, orderNumber: order.orderNumber },
        }).catch(() => {});
      }
    }

    res.json({ success: true, data: txn });
  })
);

// Admin Transactions & Refund Processing
paymentsRouter.get(
  '/admin/transactions',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.PAYMENTS_READ),
  asyncHandler(async (_req, res) => {
    const txns = await PaymentTransaction.find().sort({ createdAt: -1 }).limit(100).lean();
    res.json({ success: true, data: txns });
  })
);

paymentsRouter.post(
  '/admin/transactions/:transactionId/refund',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.PAYMENTS_MANAGE),
  validateBody(z.object({ amount: z.number().min(1), reason: z.string().min(3) })),
  asyncHandler(async (req, res) => {
    const txn = await PaymentTransaction.findOne({ transactionId: req.params.transactionId });
    if (!txn) throw new AppError(404, 'NOT_FOUND', 'TRANSACTION_NOT_FOUND');

    txn.status = 'refunded';
    txn.refundAmount = req.body.amount;
    txn.refundReason = req.body.reason;
    await txn.save();

    const order = await Order.findByIdAndUpdate(
      txn.orderId,
      { $set: { 'payment.status': 'refunded', status: 'refunded' } },
      { new: true }
    );

    if (order) {
      dispatchEventNotification({
        eventKey: 'refund_processed',
        userId: order.userId ? String(order.userId) : undefined,
        email: order.customer.email,
        mobile: order.customer.mobile,
        vars: { amount: req.body.amount },
      }).catch(() => {});
    }

    res.json({ success: true, data: txn });
  })
);

// --- COD Collection & Settlement Reconciliation (Section 39) ---
paymentsRouter.get(
  '/admin/cod-settlements',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.PAYMENTS_READ),
  asyncHandler(async (_req, res) => {
    const [settlements, pendingCodAgg] = await Promise.all([
      CodSettlement.find().sort({ createdAt: -1 }).limit(50).lean(),
      Order.aggregate([
        { $match: { 'payment.method': 'cod', status: 'delivered', 'payment.status': { $ne: 'paid' } } },
        { $group: { _id: null, pendingCodTotal: { $sum: '$pricing.totalAmount' }, count: { $sum: 1 } } },
      ]),
    ]);
    res.json({
      success: true,
      data: {
        pendingCod: pendingCodAgg[0] || { pendingCodTotal: 0, count: 0 },
        settlements,
      },
    });
  })
);

paymentsRouter.post(
  '/admin/cod-settlements',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.PAYMENTS_MANAGE),
  validateBody(
    z.object({
      courierProvider: z.string(),
      orderIds: z.array(z.string()).min(1),
      grossCodCollected: z.number().min(0),
      deliveryChargeDeducted: z.number().min(0).default(0),
      returnChargeDeducted: z.number().min(0).default(0),
      status: z.enum(['pending', 'reconciled', 'received']).default('received'),
      notes: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const netReceivable = Math.max(
      0,
      req.body.grossCodCollected - req.body.deliveryChargeDeducted - req.body.returnChargeDeducted
    );
    const settlement = await CodSettlement.create({
      ...req.body,
      settlementBatchNo: `COD-${generateRandomToken(3).toUpperCase()}`,
      netReceivable,
      settledAt: req.body.status === 'received' ? new Date() : undefined,
      recordedBy: req.auth!.userId,
    });

    if (req.body.status === 'received') {
      await Order.updateMany(
        { _id: { $in: req.body.orderIds } },
        { $set: { 'payment.status': 'paid', 'payment.paidAmount': 0 } }
      );
    }

    res.status(201).json({ success: true, data: settlement });
  })
);
