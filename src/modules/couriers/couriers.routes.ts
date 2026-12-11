import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env';
import { PERMISSIONS } from '../../config/roles';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { AppError, asyncHandler } from '../../middleware/errorHandler';
import { requireDatabase, validateBody } from '../../middleware/validate';
import { SiteConfig } from '../../models/Cms';
import { CourierConfig, CourierShipment, DeliveryChargeRule, type ICourierConfig } from '../../models/Courier';
import { FreeDeliveryRule } from '../../models/Marketing';
import { Order } from '../../models/Order';
import { decryptSecret, encryptSecret } from '../../utils/security';
import { estimateDeliveryWindow } from '../../utils/skuAndEta';
import { dispatchEventNotification, recordAuditLog } from '../shared/auditAndNotify';
import { getCourierAdapter, mergeCourierCredentials } from './courierAdapters';

export const couriersRouter = Router();

const COURIER_PROVIDERS: ReadonlyArray<ICourierConfig['provider']> = [
  'pathao',
  'steadfast',
  'redx',
  'paperfly',
  'ecourier',
  'custom',
];

function parseCourierProvider(raw: string): ICourierConfig['provider'] {
  if (!COURIER_PROVIDERS.includes(raw as ICourierConfig['provider'])) {
    throw new AppError(400, 'VALIDATION_ERROR', 'INVALID_COURIER_PROVIDER');
  }
  return raw as ICourierConfig['provider'];
}

function decodeCreds(encrypted: string): Record<string, string> {
  if (!encrypted) return {};
  const raw = decryptSecret(encrypted);
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, string>;
  } catch {
    return {};
  }
}

// --- Courier Configuration (Section 33) ---
couriersRouter.get(
  '/admin/configs',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.COURIER_CONFIG),
  asyncHandler(async (_req, res) => {
    const configs = await CourierConfig.find()
      .select('-credentialsEncrypted -webhookSecretEncrypted')
      .lean();
    res.json({ success: true, data: configs });
  })
);

couriersRouter.put(
  '/admin/configs/:provider',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.COURIER_CONFIG),
  validateBody(
    z.object({
      displayName: z.string().optional(),
      isEnabled: z.boolean().optional(),
      isDefault: z.boolean().optional(),
      baseUrl: z.string().optional(),
      credentials: z.record(z.string(), z.string()).optional(),
      serviceTypes: z.array(z.string()).optional(),
      defaultCodPercent: z.number().min(0).max(20).optional(),
      baseDeliveryCharge: z.number().min(0).optional(),
      webhookSecret: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const provider = parseCourierProvider(String(req.params.provider));
    const { credentials, webhookSecret, isDefault, ...rest } = req.body;

    if (isDefault) {
      await CourierConfig.updateMany({}, { $set: { isDefault: false } });
    }

    const update: Record<string, unknown> = { ...rest };
    if (isDefault !== undefined) update.isDefault = isDefault;
    if (credentials) {
      update.credentialsEncrypted = encryptSecret(JSON.stringify(credentials));
    }
    if (webhookSecret) {
      update.webhookSecretEncrypted = encryptSecret(webhookSecret);
    }

    const updated = await CourierConfig.findOneAndUpdate(
      { provider },
      { $set: update },
      { new: true, upsert: true }
    ).select('-credentialsEncrypted -webhookSecretEncrypted');

    await recordAuditLog({
      req,
      action: 'courier_config_updated',
      resource: 'courier_config',
      resourceId: provider,
    });

    res.json({ success: true, data: updated });
  })
);

couriersRouter.post(
  '/admin/configs/:provider/test',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.COURIER_CONFIG),
  asyncHandler(async (req, res) => {
    const provider = parseCourierProvider(String(req.params.provider));
    const cfg = await CourierConfig.findOne({ provider });
    const dbCreds = cfg ? decodeCreds(cfg.credentialsEncrypted) : {};
    const merged = mergeCourierCredentials(provider, dbCreds);
    const adapter = getCourierAdapter(provider);

    const result = await adapter.testConnection(merged, cfg?.baseUrl);
    if (cfg) {
      cfg.lastTestedAt = new Date();
      cfg.lastTestSuccess = result.ok;
      await cfg.save();
    }

    res.json({ success: true, data: result });
  })
);

// --- Single & Bulk Order Submission with Idempotency & Duplicate Protection (Section 34) ---
couriersRouter.post(
  '/admin/submit',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.COURIER_DISPATCH),
  validateBody(
    z.object({
      orderNumbers: z.array(z.string()).min(1).max(100),
      provider: z.enum(['pathao', 'steadfast', 'redx', 'paperfly', 'ecourier', 'custom']).optional(),
      serviceType: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const defaultCfg = await CourierConfig.findOne(
      req.body.provider ? { provider: req.body.provider } : { isDefault: true }
    );
    const provider = req.body.provider || defaultCfg?.provider || 'steadfast';
    const dbCreds = defaultCfg ? decodeCreds(defaultCfg.credentialsEncrypted) : {};
    const mergedCreds = mergeCourierCredentials(provider, dbCreds);
    const adapter = getCourierAdapter(provider);

    const results: Array<{ orderNumber: string; status: string; trackingNumber?: string; error?: string }> = [];

    for (const orderNumber of req.body.orderNumbers) {
      const order = await Order.findOne({ orderNumber });
      if (!order) {
        results.push({ orderNumber, status: 'skipped', error: 'Order not found' });
        continue;
      }

      // Duplicate Booking Protection
      const idempotencyKey = `courier:${order.orderNumber}`;
      const existingShipment = await CourierShipment.findOne({
        $or: [{ idempotencyKey }, { orderId: order._id }],
      });
      if (existingShipment || order.courier?.consignmentId) {
        results.push({
          orderNumber,
          status: 'duplicate_prevented',
          trackingNumber: existingShipment?.trackingNumber || order.courier?.trackingNumber,
        });
        continue;
      }

      const codAmount =
        order.payment.method === 'cod'
          ? Math.max(0, order.pricing.totalAmount - order.payment.paidAmount)
          : 0;

      try {
        const booking = await adapter.createParcel(
          {
            orderNumber: order.orderNumber,
            recipientName: order.customer.name,
            recipientPhone: order.customer.mobile,
            recipientAddress: `${order.shippingAddress.fullAddress}, ${order.shippingAddress.upazila}, ${order.shippingAddress.district}`,
            division: order.shippingAddress.division,
            district: order.shippingAddress.district,
            upazila: order.shippingAddress.upazila,
            codAmount,
            weightKg: 0.5,
            serviceType: req.body.serviceType,
            note: order.shippingAddress.additionalInstructions,
          },
          mergedCreds,
          defaultCfg?.baseUrl
        );

        const shipment = await CourierShipment.create({
          orderId: order._id,
          orderNumber: order.orderNumber,
          provider,
          idempotencyKey,
          consignmentId: booking.consignmentId,
          trackingNumber: booking.trackingNumber,
          serviceType: req.body.serviceType,
          codAmount,
          deliveryFee: booking.deliveryFee || defaultCfg?.baseDeliveryCharge || order.pricing.deliveryCharge,
          bookingStatus: booking.bookingStatus,
          trackingHistory: [
            {
              status: booking.bookingStatus,
              message: `Submitted to ${provider}`,
              timestamp: new Date(),
            },
          ],
          rawResponse: booking.raw,
        });

        order.courier = {
          provider,
          consignmentId: booking.consignmentId,
          trackingNumber: booking.trackingNumber,
          bookingStatus: booking.bookingStatus,
          shipmentId: shipment._id as unknown as never,
        };
        order.status = 'courier_assigned';
        order.statusHistory.push({
          status: 'courier_assigned',
          note: `Booked via ${provider} (${booking.trackingNumber})`,
          changedBy: req.auth!.userId as unknown as never,
          changedAt: new Date(),
        });
        await order.save();

        results.push({ orderNumber, status: 'submitted', trackingNumber: booking.trackingNumber });
      } catch (err) {
        results.push({ orderNumber, status: 'failed', error: (err as Error).message });
      }
    }

    await recordAuditLog({
      req,
      action: 'courier_bulk_submission',
      resource: 'courier',
      after: { provider, count: req.body.orderNumbers.length, results },
    });

    res.json({ success: true, data: results });
  })
);

// --- Courier Tracking & Webhook Sync (Section 35) ---
couriersRouter.get(
  '/track/:orderNumber',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const shipment = await CourierShipment.findOne({ orderNumber: req.params.orderNumber }).lean();
    if (!shipment) throw new AppError(404, 'NOT_FOUND', 'SHIPMENT_NOT_FOUND');
    res.json({ success: true, data: shipment });
  })
);

couriersRouter.post(
  '/webhooks/:provider',
  requireDatabase,
  asyncHandler(async (req, res) => {
    const { trackingNumber, consignmentId, status, message, location } = req.body as Record<string, string>;
    const shipment = await CourierShipment.findOne({
      provider: req.params.provider,
      $or: [{ trackingNumber }, { consignmentId }],
    });

    if (!shipment) {
      return res.status(202).json({ success: true, ignored: true });
    }

    shipment.deliveryStatus = status;
    shipment.trackingHistory.push({
      status: status || 'update',
      message,
      location,
      timestamp: new Date(),
    });
    await shipment.save();

    const normalized = (status || '').toLowerCase();
    const order = await Order.findById(shipment.orderId);
    if (order) {
      if (normalized.includes('deliver')) {
        order.status = 'delivered';
        dispatchEventNotification({
          eventKey: 'order_delivered',
          userId: order.userId ? String(order.userId) : undefined,
          email: order.customer.email,
          mobile: order.customer.mobile,
          vars: { orderNumber: order.orderNumber },
        }).catch(() => {});
      } else if (normalized.includes('transit') || normalized.includes('pickup')) {
        order.status = 'in_transit';
      } else if (normalized.includes('return')) {
        order.status = 'returned';
      }
      if (
        normalized.includes('deliver') ||
        normalized.includes('fail') ||
        normalized.includes('reschedul') ||
        normalized.includes('unavailable') ||
        normalized.includes('refus')
      ) {
        const attemptOutcome = normalized.includes('deliver')
          ? 'delivered'
          : normalized.includes('reschedul')
          ? 'rescheduled'
          : normalized.includes('refus')
          ? 'refused'
          : normalized.includes('address')
          ? 'wrong_address'
          : 'customer_unavailable';
        order.deliveryAttempts.push({
          attemptNumber: (order.deliveryAttempts?.length || 0) + 1,
          attemptedAt: new Date(),
          outcome: attemptOutcome,
          note: message || `Courier status: ${status}`,
        });
      }
      order.courier.bookingStatus = status;
      order.statusHistory.push({ status: order.status, note: `Courier webhook: ${status}`, changedAt: new Date() });
      await order.save();
    }

    res.json({ success: true });
  })
);

// Record Delivery Attempt Manually / Courier Sync (Section 128)
couriersRouter.post(
  '/admin/:orderNumber/delivery-attempt',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.COURIER_DISPATCH),
  validateBody(
    z.object({
      outcome: z.enum(['delivered', 'customer_unavailable', 'wrong_address', 'rescheduled', 'refused']),
      note: z.string().max(400).optional(),
      courierStaffName: z.string().max(100).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const order = await Order.findOne({ orderNumber: req.params.orderNumber });
    if (!order) throw new AppError(404, 'NOT_FOUND', 'ORDER_NOT_FOUND');

    const attempt = {
      attemptNumber: (order.deliveryAttempts?.length || 0) + 1,
      attemptedAt: new Date(),
      outcome: req.body.outcome,
      note: req.body.note,
      courierStaffName: req.body.courierStaffName,
      loggedBy: req.auth!.userId as unknown as never,
    };
    order.deliveryAttempts.push(attempt);
    if (req.body.outcome === 'delivered') {
      order.status = 'delivered';
      order.statusHistory.push({
        status: 'delivered',
        note: req.body.note || 'Delivered on attempt #' + attempt.attemptNumber,
        changedBy: req.auth!.userId as unknown as never,
        changedAt: new Date(),
      });
    }
    await order.save();

    res.status(201).json({ success: true, data: order.deliveryAttempts });
  })
);

// --- Delivery Charge Rules (Section 36) ---
couriersRouter.get(
  '/delivery-charges',
  requireDatabase,
  asyncHandler(async (_req, res) => {
    const rules = await DeliveryChargeRule.find({ isActive: true }).sort({ priority: 1 }).lean();
    res.json({ success: true, data: rules });
  })
);

couriersRouter.post(
  '/admin/delivery-charges',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.COURIER_CONFIG),
  validateBody(
    z.object({
      name: z.string().min(2),
      division: z.string().optional(),
      district: z.string().optional(),
      upazila: z.string().optional(),
      deliveryZone: z.string().optional(),
      courierProvider: z.string().optional(),
      parcelSize: z.enum(['small', 'medium', 'large']).optional(),
      baseCharge: z.number().min(0),
      extraChargePerKg: z.number().min(0).optional(),
      priority: z.number().int().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const rule = await DeliveryChargeRule.create(req.body);
    res.status(201).json({ success: true, data: rule });
  })
);

// Public Pre-Checkout Delivery Fee Estimator (Section 18 & 36)
couriersRouter.post(
  '/estimate-fee',
  requireDatabase,
  validateBody(
    z.object({
      division: z.string().min(2).default('Dhaka'),
      district: z.string().optional(),
      upazila: z.string().optional(),
      parcelSize: z.enum(['small', 'medium', 'large']).optional(),
      weightKg: z.number().min(0.1).max(200).default(0.5),
      cartSubtotal: z.number().min(0).default(0),
    })
  ),
  asyncHandler(async (req, res) => {
    const [rules, freeAreaRules, siteConfig] = await Promise.all([
      DeliveryChargeRule.find({ isActive: true }).sort({ priority: 1 }).lean(),
      FreeDeliveryRule.find({ isActive: true, ruleType: 'area' }).lean(),
      SiteConfig.findOne({ key: 'default' }).lean(),
    ]);

    const matchedRule = rules.find(
      (r) =>
        (!r.upazila || r.upazila.toLowerCase() === (req.body.upazila || '').toLowerCase()) &&
        (!r.district || r.district.toLowerCase() === (req.body.district || '').toLowerCase()) &&
        (!r.division || r.division.toLowerCase() === req.body.division.toLowerCase()) &&
        (!r.parcelSize || !req.body.parcelSize || r.parcelSize === req.body.parcelSize)
    );

    const isDhaka = req.body.division.toLowerCase() === 'dhaka';
    const baseCharge =
      matchedRule?.baseCharge ??
      (isDhaka
        ? siteConfig?.businessRules?.insideDhakaCharge ?? env.defaults.insideDhakaCharge
        : siteConfig?.businessRules?.outsideDhakaCharge ?? env.defaults.outsideDhakaCharge);

    const extraWeightKg = Math.max(0, Math.ceil(req.body.weightKg - 1));
    const weightSurcharge = extraWeightKg * (matchedRule?.extraChargePerKg ?? 0);
    const calculatedCharge = baseCharge + weightSurcharge;

    const isFreeArea = freeAreaRules.some(
      (r) =>
        r.divisions?.includes(req.body.division) ||
        (req.body.district && r.districts?.includes(req.body.district)) ||
        (req.body.upazila && r.upazilas?.includes(req.body.upazila))
    );

    const freeMin = siteConfig?.businessRules?.freeDeliveryMinOrderAmount || 0;
    const qualifiesBySubtotal = freeMin > 0 && req.body.cartSubtotal >= freeMin;
    const freeDeliveryApplied = isFreeArea || qualifiesBySubtotal;

    const estimatedDelivery = estimateDeliveryWindow({
      division: req.body.division,
      district: req.body.district,
    });

    res.json({
      success: true,
      data: {
        baseCharge,
        weightSurcharge,
        estimatedFee: freeDeliveryApplied ? 0 : calculatedCharge,
        freeDeliveryApplied,
        freeDeliveryReason: isFreeArea ? 'area' : qualifiesBySubtotal ? 'minimum_order' : undefined,
        amountNeededForFreeDelivery:
          freeMin > 0 && !freeDeliveryApplied ? Math.max(0, freeMin - req.body.cartSubtotal) : 0,
        estimatedDelivery,
      },
    });
  })
);

// Courier Performance Analytics (Section 35 & 81)
couriersRouter.get(
  '/admin/performance',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.COURIER_CONFIG),
  asyncHandler(async (_req, res) => {
    const stats = await Order.aggregate([
      { $match: { 'courier.provider': { $exists: true, $ne: null } } },
      {
        $group: {
          _id: '$courier.provider',
          totalShipments: { $sum: 1 },
          deliveredCount: { $sum: { $cond: [{ $eq: ['$status', 'delivered'] }, 1, 0] } },
          returnedCount: { $sum: { $cond: [{ $eq: ['$status', 'returned'] }, 1, 0] } },
          inTransitCount: {
            $sum: { $cond: [{ $in: ['$status', ['courier_assigned', 'shipped', 'in_transit']] }, 1, 0] },
          },
          totalOrderValue: { $sum: '$pricing.totalAmount' },
        },
      },
      { $sort: { totalShipments: -1 } },
    ]);

    const enriched = stats.map((s) => ({
      provider: s._id,
      totalShipments: s.totalShipments,
      deliveredCount: s.deliveredCount,
      returnedCount: s.returnedCount,
      inTransitCount: s.inTransitCount,
      deliverySuccessRatePercent:
        s.totalShipments > 0 ? Math.round((s.deliveredCount / s.totalShipments) * 1000) / 10 : 0,
      returnRatePercent:
        s.totalShipments > 0 ? Math.round((s.returnedCount / s.totalShipments) * 1000) / 10 : 0,
      totalOrderValue: s.totalOrderValue,
    }));

    res.json({ success: true, data: enriched });
  })
);
