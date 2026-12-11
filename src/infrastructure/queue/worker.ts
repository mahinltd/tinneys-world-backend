import { env } from '../../config/env';
import { Cart } from '../../models/CartWishlistAlert';
import { AuditLog, Notification, SmsLog, WebhookLog } from '../../models/Communication';
import { SecurityEvent, UserSession } from '../../models/Operations';
import { AiTaskQueue } from '../../models/AiSystem';
import { executeAiTask } from '../ai/aiOrchestrator';
import { sendEmailViaResend } from '../email/resendClient';
import { isMongoConnected } from '../database/mongo';

let logRenewTimer: NodeJS.Timeout | null = null;
let abandonedCartTimer: NodeJS.Timeout | null = null;
let webhookRetryTimer: NodeJS.Timeout | null = null;
let aiQueueTimer: NodeJS.Timeout | null = null;

export interface WorkerStats {
  running: boolean;
  lastLogRenewAt: string | null;
  lastAbandonedCartSweepAt: string | null;
  lastWebhookRetryAt: string | null;
  lastAiQueueSweepAt: string | null;
  renewIntervalMinutes: number;
  ttlsDays: {
    auditLog: number;
    smsLog: number;
    notification: number;
  };
}

const workerStats: WorkerStats = {
  running: false,
  lastLogRenewAt: null,
  lastAbandonedCartSweepAt: null,
  lastWebhookRetryAt: null,
  lastAiQueueSweepAt: null,
  renewIntervalMinutes: env.logs.renewIntervalMinutes,
  ttlsDays: {
    auditLog: env.logs.auditLogTtlDays,
    smsLog: env.logs.smsLogTtlDays,
    notification: env.logs.notificationTtlDays,
  },
};

export function computeTtlExpiryDate(ttlDays: number, fromDate = new Date()): Date {
  return new Date(fromDate.getTime() + ttlDays * 24 * 60 * 60 * 1000);
}

/**
 * Runs every LOG_RENEW_INTERVAL_MINUTES:
 * Ensures expired AuditLog, SmsLog, and Notification documents are purged
 * and ensures MongoDB TTL indexes are synced.
 */
export async function runLogRetentionRenewal(): Promise<{
  deletedAuditLogs: number;
  deletedSmsLogs: number;
  deletedNotifications: number;
  deletedSecurityEvents: number;
  deletedExpiredSessions: number;
}> {
  workerStats.lastLogRenewAt = new Date().toISOString();
  if (!isMongoConnected()) {
    return {
      deletedAuditLogs: 0,
      deletedSmsLogs: 0,
      deletedNotifications: 0,
      deletedSecurityEvents: 0,
      deletedExpiredSessions: 0,
    };
  }

  const now = new Date();
  const [auditRes, smsRes, notifRes, secRes, sessRes] = await Promise.all([
    AuditLog.deleteMany({ expiresAt: { $lte: now } }),
    SmsLog.deleteMany({ expiresAt: { $lte: now } }),
    Notification.deleteMany({ expiresAt: { $lte: now } }),
    SecurityEvent.deleteMany({ expiresAt: { $lte: now } }),
    UserSession.deleteMany({ expiresAt: { $lte: now } }),
  ]);

  return {
    deletedAuditLogs: auditRes.deletedCount || 0,
    deletedSmsLogs: smsRes.deletedCount || 0,
    deletedNotifications: notifRes.deletedCount || 0,
    deletedSecurityEvents: secRes.deletedCount || 0,
    deletedExpiredSessions: sessRes.deletedCount || 0,
  };
}

export async function runAbandonedCartSweep(): Promise<number> {
  workerStats.lastAbandonedCartSweepAt = new Date().toISOString();
  if (!isMongoConnected()) return 0;

  const cutoff = new Date(Date.now() - env.workers.abandonedCartDelayMinutes * 60 * 1000);
  const abandonedCarts = await Cart.find({
    'items.0': { $exists: true },
    lastActivityAt: { $lte: cutoff },
    abandonedReminderSentAt: { $exists: false },
    recoveryEmail: { $exists: true, $ne: '' },
  }).limit(50);

  let sentCount = 0;
  for (const cart of abandonedCarts) {
    if (cart.recoveryEmail) {
      const emailRes = await sendEmailViaResend({
        to: cart.recoveryEmail,
        subject: "Tinney's World - আপনার কার্টে থাকা পণ্যগুলো অপেক্ষা করছে",
        html: `<p>আপনার কার্টে ${cart.items.length}টি পণ্য রয়েছে। স্টক শেষ হওয়ার আগেই অর্ডার সম্পন্ন করুন!</p>`,
      });
      if (emailRes.sent) sentCount++;
    }
    cart.abandonedReminderSentAt = new Date();
    await cart.save();
  }
  return sentCount;
}

export async function runWebhookRetrySweep(): Promise<number> {
  workerStats.lastWebhookRetryAt = new Date().toISOString();
  if (!isMongoConnected()) return 0;

  const pending = await WebhookLog.find({
    status: 'failed',
    attempts: { $lt: 5 },
    nextRetryAt: { $lte: new Date() },
  })
    .populate('webhookId')
    .limit(20);

  let retried = 0;
  for (const log of pending) {
    const endpoint = log.webhookId as unknown as { url?: string; isActive?: boolean } | null;
    if (!endpoint?.url || !endpoint.isActive) continue;
    try {
      const res = await fetch(endpoint.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: log.event, payload: log.payload }),
      });
      log.attempts += 1;
      log.responseCode = res.status;
      if (res.ok) {
        log.status = 'delivered';
      } else {
        log.nextRetryAt = new Date(Date.now() + log.attempts * 60_000);
      }
      await log.save();
      retried++;
    } catch (err) {
      log.attempts += 1;
      log.lastError = (err as Error).message;
      log.nextRetryAt = new Date(Date.now() + log.attempts * 60_000);
      await log.save();
    }
  }
  return retried;
}

export async function runAiTaskQueueSweep(): Promise<number> {
  workerStats.lastAiQueueSweepAt = new Date().toISOString();
  if (!isMongoConnected()) return 0;

  const now = new Date();
  const jobs = await AiTaskQueue.find({
    status: { $in: ['queued', 'failed'] },
    $or: [{ nextRetryAt: { $exists: false } }, { nextRetryAt: { $lte: now } }],
  })
    .sort({ createdAt: 1 })
    .limit(10);

  let processed = 0;
  for (const job of jobs) {
    if (job.attempts >= job.maxAttempts) {
      job.status = 'dead_letter';
      await job.save();
      continue;
    }

    job.status = 'processing';
    job.attempts += 1;
    await job.save();

    try {
      const taskTypeMap: Record<string, 'description' | 'sentiment' | 'insights' | 'chat'> = {
        description_generator: 'description',
        review_sentiment: 'sentiment',
        business_insights: 'insights',
        custom_task: 'chat',
      };
      const featureKey = (job.featureKey as
        | 'description_generator'
        | 'review_sentiment'
        | 'business_insights'
        | 'product_search'
        | 'product_recommendation'
        | 'customer_support'
        | 'category_search_assistant') || 'business_insights';

      const result = await executeAiTask({
        featureKey,
        taskType: taskTypeMap[job.jobType] || 'chat',
        variables: (job.payload || {}) as Record<string, string | number | boolean | undefined>,
      });

      job.status = 'completed';
      job.result = (result.parsedJson || { text: result.text }) as Record<string, unknown>;
      job.providerUsed = result.providerKey;
      job.modelUsed = result.modelId;
      job.completedAt = new Date();
      job.lastError = undefined;
      await job.save();
      processed++;
    } catch (err) {
      job.lastError = (err as Error).message;
      if (job.attempts >= job.maxAttempts) {
        job.status = 'dead_letter';
      } else {
        job.status = 'failed';
        job.nextRetryAt = new Date(Date.now() + job.attempts * 60_000);
      }
      await job.save();
    }
  }
  return processed;
}

export function startBackgroundWorkers(): void {
  if (workerStats.running) return;
  workerStats.running = true;

  const logIntervalMs = env.logs.renewIntervalMinutes * 60 * 1000;
  logRenewTimer = setInterval(() => {
    runLogRetentionRenewal().catch((err) =>
      console.error('[Worker:LogRetention] Error:', (err as Error).message)
    );
  }, logIntervalMs);

  abandonedCartTimer = setInterval(() => {
    runAbandonedCartSweep().catch((err) =>
      console.error('[Worker:AbandonedCart] Error:', (err as Error).message)
    );
  }, 15 * 60 * 1000);

  webhookRetryTimer = setInterval(() => {
    runWebhookRetrySweep().catch((err) =>
      console.error('[Worker:WebhookRetry] Error:', (err as Error).message)
    );
  }, 5 * 60 * 1000);

  aiQueueTimer = setInterval(() => {
    runAiTaskQueueSweep().catch((err) =>
      console.error('[Worker:AiQueue] Error:', (err as Error).message)
    );
  }, env.ai.queueIntervalSeconds * 1000);
}

export function stopBackgroundWorkers(): void {
  if (logRenewTimer) clearInterval(logRenewTimer);
  if (abandonedCartTimer) clearInterval(abandonedCartTimer);
  if (webhookRetryTimer) clearInterval(webhookRetryTimer);
  if (aiQueueTimer) clearInterval(aiQueueTimer);
  logRenewTimer = null;
  abandonedCartTimer = null;
  webhookRetryTimer = null;
  aiQueueTimer = null;
  workerStats.running = false;
}

export function getWorkerStats(): WorkerStats {
  return { ...workerStats };
}
