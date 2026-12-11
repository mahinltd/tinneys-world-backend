import type { Request } from 'express';
import { env } from '../../config/env';
import { sendEmailViaResend } from '../../infrastructure/email/resendClient';
import { sendPushNotification } from '../../infrastructure/push/firebasePush';
import { computeTtlExpiryDate } from '../../infrastructure/queue/worker';
import { dispatchSms, dispatchWhatsAppMessage } from '../../infrastructure/sms/smsService';
import {
  AuditLog,
  Notification,
  NotificationTemplate,
  SmsLog,
  WebhookEndpoint,
  WebhookLog,
} from '../../models/Communication';
import { SecurityEvent } from '../../models/Operations';
import { User } from '../../models/User';
import { decryptSecret, generateHmacSignature, isSafeExternalUrl } from '../../utils/security';

export async function recordAuditLog(params: {
  req?: Request;
  actorId?: string;
  actorEmail?: string;
  actorRole?: string;
  action: string;
  resource: string;
  resourceId?: string;
  before?: unknown;
  after?: unknown;
}) {
  try {
    await AuditLog.create({
      actorId: params.actorId || params.req?.auth?.userId,
      actorEmail: params.actorEmail || params.req?.auth?.email,
      actorRole: params.actorRole || params.req?.auth?.role,
      action: params.action,
      resource: params.resource,
      resourceId: params.resourceId,
      before: params.before,
      after: params.after,
      ipAddress: params.req?.ip,
      userAgent: params.req?.headers['user-agent'],
      expiresAt: computeTtlExpiryDate(env.logs.auditLogTtlDays),
    });
  } catch (err) {
    console.warn('[AuditLog] Failed to persist:', (err as Error).message);
  }
}

export async function recordSecurityEvent(params: {
  req?: Request;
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
  severity?: 'low' | 'medium' | 'high' | 'critical';
  userId?: string;
  identifier?: string;
  details?: Record<string, unknown>;
}) {
  try {
    await SecurityEvent.create({
      eventType: params.eventType,
      severity: params.severity || 'medium',
      userId: params.userId || params.req?.auth?.userId,
      identifier: params.identifier || params.req?.auth?.email,
      ipAddress: params.req?.ip,
      userAgent: params.req?.headers['user-agent'],
      details: params.details,
      expiresAt: computeTtlExpiryDate(env.logs.auditLogTtlDays),
    });
  } catch {
    // Non-blocking
  }
}

function interpolateTemplate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => String(vars[key] ?? ''));
}

export async function dispatchEventNotification(options: {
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
  userId?: string;
  email?: string;
  mobile?: string;
  lang?: 'bn' | 'en';
  vars?: Record<string, string | number>;
  data?: Record<string, string>;
}) {
  const lang = options.lang || env.defaultLanguage;
  const vars = options.vars || {};

  const template = await NotificationTemplate.findOne({ eventKey: options.eventKey }).lean();
  if (template && !template.isEnabled) return;

  const title = template
    ? interpolateTemplate(template.title[lang] || template.title.bn, vars)
    : options.eventKey;
  const body = template
    ? interpolateTemplate(template.body[lang] || template.body.bn, vars)
    : '';

  const notifExpiry = computeTtlExpiryDate(env.logs.notificationTtlDays);

  // In-app notification
  if (options.userId) {
    await Notification.create({
      userId: options.userId,
      channel: 'in_app',
      eventKey: options.eventKey,
      title,
      body,
      data: options.data,
      status: 'sent',
      expiresAt: notifExpiry,
    }).catch(() => {});

    // Push via Firebase
    if (!template || template.channels.push) {
      const user = await User.findById(options.userId).select('fcmTokens').lean();
      if (user?.fcmTokens?.length) {
        const pushRes = await sendPushNotification({
          tokens: user.fcmTokens,
          title,
          body,
          data: options.data,
        });
        await Notification.create({
          userId: options.userId,
          channel: 'push',
          eventKey: options.eventKey,
          title,
          body,
          status: pushRes.successCount > 0 ? 'sent' : 'failed',
          expiresAt: notifExpiry,
        }).catch(() => {});
      }
    }
  }

  // Email via Resend
  if (options.email && (!template || template.channels.email)) {
    const emailRes = await sendEmailViaResend({
      to: options.email,
      subject: `${env.appName} - ${title}`,
      html: `<div style="font-family:sans-serif;padding:16px"><h2>${title}</h2><p>${body}</p></div>`,
      text: `${title}\n\n${body}`,
    });
    await Notification.create({
      userId: options.userId,
      channel: 'email',
      eventKey: options.eventKey,
      title,
      body,
      status: emailRes.sent ? 'sent' : 'failed',
      expiresAt: notifExpiry,
    }).catch(() => {});
  }

  // SMS
  if (options.mobile && (!template || template.channels.sms)) {
    const smsRes = await dispatchSms({ mobile: options.mobile, message: `${title}: ${body}` });
    await SmsLog.create({
      mobile: options.mobile,
      message: `${title}: ${body}`,
      provider: smsRes.provider,
      eventKey: options.eventKey,
      status: smsRes.sent ? 'sent' : 'failed',
      providerMessageId: smsRes.providerMessageId,
      error: smsRes.error,
      expiresAt: computeTtlExpiryDate(env.logs.smsLogTtlDays),
    }).catch(() => {});
  }

  // WhatsApp
  if (options.mobile && template?.channels.whatsapp) {
    await dispatchWhatsAppMessage({ mobile: options.mobile, text: `${title}: ${body}` }).catch(() => {});
  }
}

export async function emitWebhookEvent(event: string, payload: Record<string, unknown>) {
  try {
    const endpoints = await WebhookEndpoint.find({ isActive: true, events: event }).lean();
    for (const ep of endpoints) {
      if (!isSafeExternalUrl(ep.url)) continue;
      const bodyStr = JSON.stringify({ event, timestamp: new Date().toISOString(), data: payload });
      const secret = decryptSecret(ep.secretEncrypted);
      const signature = generateHmacSignature(bodyStr, secret);

      try {
        const res = await fetch(ep.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Tinneys-Signature': signature,
            'X-Tinneys-Event': event,
          },
          body: bodyStr,
        });
        await WebhookLog.create({
          webhookId: ep._id,
          event,
          payload,
          status: res.ok ? 'delivered' : 'failed',
          attempts: 1,
          responseCode: res.status,
          nextRetryAt: res.ok ? undefined : new Date(Date.now() + 60_000),
        });
      } catch (err) {
        await WebhookLog.create({
          webhookId: ep._id,
          event,
          payload,
          status: 'failed',
          attempts: 1,
          lastError: (err as Error).message,
          nextRetryAt: new Date(Date.now() + 60_000),
        });
      }
    }
  } catch {
    // Non-blocking
  }
}
