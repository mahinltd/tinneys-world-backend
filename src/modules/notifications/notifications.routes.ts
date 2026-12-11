import { Router } from 'express';
import { z } from 'zod';
import { PERMISSIONS } from '../../config/roles';
import { sendEmailViaResend } from '../../infrastructure/email/resendClient';
import { sendPushNotification } from '../../infrastructure/push/firebasePush';
import { computeTtlExpiryDate } from '../../infrastructure/queue/worker';
import { env } from '../../config/env';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { AppError, asyncHandler } from '../../middleware/errorHandler';
import { requireDatabase, validateBody } from '../../middleware/validate';
import {
  NewsletterSubscriber,
  Notification,
  NotificationTemplate,
  type INotificationTemplate,
} from '../../models/Communication';
import { EmailTemplate, NotificationRule, SmsTemplate } from '../../models/Operations';
import { User } from '../../models/User';
import { buildPagination } from '../../utils/slug';

export const notificationsRouter = Router();

// User In-App Notification History (auto-expires after NOTIFICATION_TTL_DAYS)
notificationsRouter.get(
  '/my',
  requireDatabase,
  requireAuth,
  asyncHandler(async (req, res) => {
    const { page, limit, skip } = buildPagination(req.query.page, req.query.limit);
    const [items, unreadCount] = await Promise.all([
      Notification.find({ userId: req.auth!.userId, channel: 'in_app' })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Notification.countDocuments({ userId: req.auth!.userId, channel: 'in_app', isRead: false }),
    ]);
    res.json({ success: true, data: items, unreadCount });
  })
);

notificationsRouter.patch(
  '/my/:id/read',
  requireDatabase,
  requireAuth,
  asyncHandler(async (req, res) => {
    await Notification.updateOne(
      { _id: req.params.id, userId: req.auth!.userId },
      { $set: { isRead: true } }
    );
    res.json({ success: true });
  })
);

// Newsletter Subscription
notificationsRouter.post(
  '/newsletter/subscribe',
  requireDatabase,
  validateBody(z.object({ email: z.string().email(), language: z.enum(['bn', 'en']).optional() })),
  asyncHandler(async (req, res) => {
    const sub = await NewsletterSubscriber.findOneAndUpdate(
      { email: req.body.email.toLowerCase() },
      { $set: { isActive: true, language: req.body.language || env.defaultLanguage } },
      { new: true, upsert: true }
    );
    res.status(201).json({ success: true, data: sub });
  })
);

// Admin Notification Templates (Section 42)
notificationsRouter.get(
  '/admin/templates',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.NOTIFICATIONS_MANAGE),
  asyncHandler(async (_req, res) => {
    const templates = await NotificationTemplate.find().sort({ eventKey: 1 }).lean();
    res.json({ success: true, data: templates });
  })
);

notificationsRouter.put(
  '/admin/templates/:eventKey',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.NOTIFICATIONS_MANAGE),
  validateBody(
    z.object({
      channels: z
        .object({
          sms: z.boolean().optional(),
          email: z.boolean().optional(),
          push: z.boolean().optional(),
          whatsapp: z.boolean().optional(),
        })
        .optional(),
      title: z.object({ bn: z.string(), en: z.string() }).optional(),
      body: z.object({ bn: z.string(), en: z.string() }).optional(),
      isEnabled: z.boolean().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const eventKey = String(req.params.eventKey) as INotificationTemplate['eventKey'];
    const tpl = await NotificationTemplate.findOneAndUpdate(
      { eventKey },
      { $set: req.body },
      { new: true }
    );
    if (!tpl) throw new AppError(404, 'NOT_FOUND', 'TEMPLATE_NOT_FOUND');
    res.json({ success: true, data: tpl });
  })
);

// Admin Broadcast Push (Firebase) & Email (Resend)
notificationsRouter.post(
  '/admin/broadcast',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.NOTIFICATIONS_MANAGE),
  validateBody(
    z.object({
      channel: z.enum(['push', 'email']),
      segment: z.string().optional(),
      title: z.string().min(2),
      body: z.string().min(2),
      url: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const filter: Record<string, unknown> = { role: 'customer', isActive: true, isDeleted: false };
    if (req.body.segment) filter.segment = req.body.segment;

    if (req.body.channel === 'push') {
      const users = await User.find({ ...filter, 'fcmTokens.0': { $exists: true } })
        .select('_id fcmTokens')
        .limit(500)
        .lean();
      const tokens = users.flatMap((u) => u.fcmTokens || []);
      const pushRes = await sendPushNotification({
        tokens,
        title: req.body.title,
        body: req.body.body,
        data: req.body.url ? { url: req.body.url } : undefined,
      });

      const expiresAt = computeTtlExpiryDate(env.logs.notificationTtlDays);
      if (users.length) {
        await Notification.insertMany(
          users.map((u) => ({
            userId: u._id,
            channel: 'push',
            eventKey: 'special_offer',
            title: req.body.title,
            body: req.body.body,
            status: pushRes.successCount > 0 ? 'sent' : 'failed',
            expiresAt,
          }))
        );
      }
      return res.json({ success: true, data: pushRes });
    }

    // Email broadcast via Resend
    const users = await User.find({
      ...filter,
      email: { $exists: true, $ne: '' },
      'privacyConsent.marketingOptIn': true,
    })
      .select('email')
      .limit(200)
      .lean();
    const emails = users.map((u) => u.email!).filter(Boolean);
    let sent = 0;
    for (const email of emails) {
      const r = await sendEmailViaResend({
        to: email,
        subject: req.body.title,
        html: `<p>${req.body.body}</p>`,
      });
      if (r.sent) sent++;
    }
    res.json({ success: true, data: { targeted: emails.length, sent } });
  })
);

// --- Automated Notification Rules (Section 196) ---
notificationsRouter.get(
  '/admin/rules',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.NOTIFICATIONS_MANAGE),
  asyncHandler(async (_req, res) => {
    const rules = await NotificationRule.find().sort({ createdAt: -1 }).lean();
    res.json({ success: true, data: rules });
  })
);

notificationsRouter.post(
  '/admin/rules',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.NOTIFICATIONS_MANAGE),
  validateBody(
    z.object({
      name: z.string().min(2),
      eventKey: z.string().min(2),
      delayMinutes: z.number().int().min(0).default(0),
      channels: z
        .object({
          sms: z.boolean().default(false),
          email: z.boolean().default(true),
          push: z.boolean().default(true),
          whatsapp: z.boolean().default(false),
        })
        .optional(),
      conditions: z.record(z.string(), z.unknown()).optional(),
      isEnabled: z.boolean().default(true),
    })
  ),
  asyncHandler(async (req, res) => {
    const rule = await NotificationRule.create(req.body);
    res.status(201).json({ success: true, data: rule });
  })
);

notificationsRouter.patch(
  '/admin/rules/:id',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.NOTIFICATIONS_MANAGE),
  asyncHandler(async (req, res) => {
    const updated = await NotificationRule.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true });
    if (!updated) throw new AppError(404, 'NOT_FOUND', 'NOTIFICATION_RULE_NOT_FOUND');
    res.json({ success: true, data: updated });
  })
);

// --- Email Template Management (Section 197) ---
notificationsRouter.get(
  '/admin/email-templates',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.NOTIFICATIONS_MANAGE),
  asyncHandler(async (_req, res) => {
    const list = await EmailTemplate.find().sort({ key: 1 }).lean();
    res.json({ success: true, data: list });
  })
);

notificationsRouter.put(
  '/admin/email-templates/:key',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.NOTIFICATIONS_MANAGE),
  validateBody(
    z.object({
      name: z.string().min(2),
      subject: z.object({ bn: z.string(), en: z.string() }),
      htmlBody: z.object({ bn: z.string(), en: z.string() }),
      variables: z.array(z.string()).default([]),
      isActive: z.boolean().default(true),
    })
  ),
  asyncHandler(async (req, res) => {
    const tpl = await EmailTemplate.findOneAndUpdate(
      { key: req.params.key },
      { $set: { ...req.body, updatedBy: req.auth!.userId } },
      { new: true, upsert: true }
    );
    res.json({ success: true, data: tpl });
  })
);

// --- SMS Template Management (Section 198) ---
notificationsRouter.get(
  '/admin/sms-templates',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.NOTIFICATIONS_MANAGE),
  asyncHandler(async (_req, res) => {
    const list = await SmsTemplate.find().sort({ key: 1 }).lean();
    res.json({ success: true, data: list });
  })
);

notificationsRouter.put(
  '/admin/sms-templates/:key',
  requireDatabase,
  requireAuth,
  requirePermission(PERMISSIONS.NOTIFICATIONS_MANAGE),
  validateBody(
    z.object({
      name: z.string().min(2),
      body: z.object({ bn: z.string(), en: z.string() }),
      variables: z.array(z.string()).default([]),
      isActive: z.boolean().default(true),
    })
  ),
  asyncHandler(async (req, res) => {
    const tpl = await SmsTemplate.findOneAndUpdate(
      { key: req.params.key },
      { $set: { ...req.body, updatedBy: req.auth!.userId } },
      { new: true, upsert: true }
    );
    res.json({ success: true, data: tpl });
  })
);
