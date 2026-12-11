import { Router } from 'express';
import { z } from 'zod';
import { PERMISSIONS } from '../../config/roles';
import { getAiAdapter, listRegisteredAdapterTypes } from '../../infrastructure/ai/adapters';
import { ensureAiCatalogBootstrapped, sanitizeProviderForResponse } from '../../infrastructure/ai/providerCatalog';
import { runAiTaskQueueSweep } from '../../infrastructure/queue/worker';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { AppError, asyncHandler } from '../../middleware/errorHandler';
import { requireDatabase, validateBody } from '../../middleware/validate';
import {
  AiFeatureMapping,
  AiProviderConfig,
  AiTaskQueue,
  AiUsageLog,
  type IAiFeatureMapping,
} from '../../models/AiSystem';
import { maskApiKey } from '../../utils/aiPolicy';
import { decryptSecret, encryptSecret, generateRandomToken, isSafeExternalUrl } from '../../utils/security';
import { recordAuditLog } from '../shared/auditAndNotify';

export const aiAdminRouter = Router();

aiAdminRouter.use(requireDatabase, requireAuth);

// 214. Central AI Admin Dashboard
aiAdminRouter.get(
  '/dashboard',
  requirePermission(PERMISSIONS.AI_READ),
  asyncHandler(async (_req, res) => {
    await ensureAiCatalogBootstrapped();
    const now = new Date();
    const todayKey = now.toISOString().slice(0, 10);
    const monthKey = now.toISOString().slice(0, 7);
    const last30d = new Date(now.getTime() - 30 * 86_400_000);

    const [providers, features, summaryAgg, byProviderAgg, dailyChart, monthlyChart, fallbackHistory, queueCounts] =
      await Promise.all([
        AiProviderConfig.find().sort({ priority: 1 }).lean(),
        AiFeatureMapping.find().select('featureKey displayName isEnabled routingStrategy defaultProvider defaultModel allowPaidTier').lean(),
        AiUsageLog.aggregate([
          { $match: { createdAt: { $gte: last30d } } },
          {
            $group: {
              _id: null,
              totalRequests: { $sum: 1 },
              successfulRequests: { $sum: { $cond: ['$success', 1, 0] } },
              failedRequests: { $sum: { $cond: ['$success', 0, 1] } },
              fallbackCount: { $sum: { $cond: ['$isFallback', 1, 0] } },
              inputTokens: { $sum: '$inputTokens' },
              outputTokens: { $sum: '$outputTokens' },
              estimatedCostUsd: { $sum: '$estimatedCostUsd' },
              todayRequests: { $sum: { $cond: [{ $eq: ['$dateKey', todayKey] }, 1, 0] } },
              monthRequests: { $sum: { $cond: [{ $eq: ['$monthKey', monthKey] }, 1, 0] } },
            },
          },
        ]),
        AiUsageLog.aggregate([
          { $match: { createdAt: { $gte: last30d } } },
          {
            $group: {
              _id: '$providerKey',
              totalRequests: { $sum: 1 },
              successfulRequests: { $sum: { $cond: ['$success', 1, 0] } },
              failedRequests: { $sum: { $cond: ['$success', 0, 1] } },
              avgLatencyMs: { $avg: '$latencyMs' },
              inputTokens: { $sum: '$inputTokens' },
              outputTokens: { $sum: '$outputTokens' },
              estimatedCostUsd: { $sum: '$estimatedCostUsd' },
            },
          },
        ]),
        AiUsageLog.aggregate([
          { $match: { createdAt: { $gte: last30d } } },
          {
            $group: {
              _id: '$dateKey',
              requests: { $sum: 1 },
              errors: { $sum: { $cond: ['$success', 0, 1] } },
              tokens: { $sum: { $add: ['$inputTokens', '$outputTokens'] } },
              costUsd: { $sum: '$estimatedCostUsd' },
            },
          },
          { $sort: { _id: 1 } },
        ]),
        AiUsageLog.aggregate([
          {
            $group: {
              _id: '$monthKey',
              requests: { $sum: 1 },
              tokens: { $sum: { $add: ['$inputTokens', '$outputTokens'] } },
              costUsd: { $sum: '$estimatedCostUsd' },
            },
          },
          { $sort: { _id: -1 } },
          { $limit: 12 },
        ]),
        AiUsageLog.find({ isFallback: true })
          .sort({ createdAt: -1 })
          .limit(20)
          .select('requestId featureKey providerKey modelId fallbackFromProvider success latencyMs createdAt')
          .lean(),
        AiTaskQueue.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      ]);

    const summary = summaryAgg[0] || {
      totalRequests: 0,
      successfulRequests: 0,
      failedRequests: 0,
      fallbackCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      todayRequests: 0,
      monthRequests: 0,
    };

    const activeProviders = providers.filter((p) => p.isEnabled && !p.emergencyDisabled);
    const totalModels = providers.reduce((s, p) => s + (p.models?.length || 0), 0);

    res.json({
      success: true,
      data: {
        overview: {
          totalProviders: providers.length,
          activeProviders: activeProviders.length,
          totalModels,
          supportedAdapters: listRegisteredAdapterTypes(),
          ...summary,
          errorRatePercent:
            summary.totalRequests > 0
              ? Number(((summary.failedRequests / summary.totalRequests) * 100).toFixed(2))
              : 0,
        },
        providersHealth: providers.map((p) => ({
          providerKey: p.providerKey,
          displayName: p.displayName,
          tier: p.tier,
          isEnabled: p.isEnabled,
          emergencyDisabled: p.emergencyDisabled,
          allowPaidFallback: p.allowPaidFallback,
          keysCount: p.keys?.length || 0,
          modelsCount: p.models?.length || 0,
          health: p.health,
          rateLimitInfo: p.rateLimitInfo,
        })),
        providerPerformance: byProviderAgg.map((row) => ({
          providerKey: row._id,
          totalRequests: row.totalRequests,
          successfulRequests: row.successfulRequests,
          failedRequests: row.failedRequests,
          errorRatePercent:
            row.totalRequests > 0 ? Number(((row.failedRequests / row.totalRequests) * 100).toFixed(2)) : 0,
          avgLatencyMs: Math.round(row.avgLatencyMs || 0),
          inputTokens: row.inputTokens,
          outputTokens: row.outputTokens,
          estimatedCostUsd: Number((row.estimatedCostUsd || 0).toFixed(6)),
        })),
        features,
        fallbackHistory,
        dailyUsageChart: dailyChart,
        monthlyUsageChart: monthlyChart,
        queueSummary: queueCounts,
      },
    });
  })
);

// 201 & 202. List all configured AI providers (keys masked)
aiAdminRouter.get(
  '/providers',
  requirePermission(PERMISSIONS.AI_READ),
  asyncHandler(async (_req, res) => {
    await ensureAiCatalogBootstrapped();
    const providers = await AiProviderConfig.find().sort({ priority: 1 }).lean();
    res.json({
      success: true,
      data: {
        supportedAdapters: listRegisteredAdapterTypes(),
        providers: providers.map((p) => sanitizeProviderForResponse(p)),
      },
    });
  })
);

// 201 & 215. Register new compatible AI provider or update base metadata
aiAdminRouter.post(
  '/providers',
  requirePermission(PERMISSIONS.AI_MANAGE),
  validateBody(
    z.object({
      providerKey: z.string().min(2).max(50).regex(/^[a-z0-9_-]+$/),
      adapterType: z.enum(['gemini', 'openai_compatible', 'cloudflare_workers_ai', 'cohere']),
      displayName: z.string().min(2).max(120),
      baseUrl: z.string().url(),
      defaultModel: z.string().min(1).max(150),
      tier: z.enum(['free', 'paid', 'mixed']).optional(),
      priority: z.number().int().min(1).max(999).optional(),
      allowPaidFallback: z.boolean().optional(),
      dailyRequestLimit: z.number().int().min(0).optional(),
      monthlyRequestLimit: z.number().int().min(0).optional(),
      monthlySpendingLimitUsd: z.number().min(0).optional(),
      extraConfig: z
        .object({
          accountId: z.string().optional(),
          headers: z.record(z.string(), z.string()).optional(),
        })
        .optional(),
      dataRetentionPolicy: z
        .object({
          zeroDataRetention: z.boolean().optional(),
          privacyCompliant: z.boolean().optional(),
          policyUrl: z.string().url().optional(),
          notes: z.string().max(400).optional(),
        })
        .optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    await ensureAiCatalogBootstrapped();
    if (!isSafeExternalUrl(req.body.baseUrl)) {
      throw new AppError(400, 'Unsafe or disallowed provider baseUrl', 'UNSAFE_PROVIDER_URL');
    }

    const provider = await AiProviderConfig.findOneAndUpdate(
      { providerKey: req.body.providerKey.toLowerCase() },
      {
        $set: {
          adapterType: req.body.adapterType,
          displayName: req.body.displayName,
          baseUrl: req.body.baseUrl,
          defaultModel: req.body.defaultModel,
          ...(req.body.tier ? { tier: req.body.tier } : {}),
          ...(req.body.priority !== undefined ? { priority: req.body.priority } : {}),
          ...(req.body.allowPaidFallback !== undefined ? { allowPaidFallback: req.body.allowPaidFallback } : {}),
          ...(req.body.dailyRequestLimit !== undefined ? { dailyRequestLimit: req.body.dailyRequestLimit } : {}),
          ...(req.body.monthlyRequestLimit !== undefined ? { monthlyRequestLimit: req.body.monthlyRequestLimit } : {}),
          ...(req.body.monthlySpendingLimitUsd !== undefined
            ? { monthlySpendingLimitUsd: req.body.monthlySpendingLimitUsd }
            : {}),
          ...(req.body.extraConfig ? { extraConfig: req.body.extraConfig } : {}),
          ...(req.body.dataRetentionPolicy ? { dataRetentionPolicy: req.body.dataRetentionPolicy } : {}),
        },
        $setOnInsert: {
          isEnabled: true,
          models: [
            {
              modelId: req.body.defaultModel,
              displayName: req.body.defaultModel,
              isEnabled: true,
              isDefault: true,
              taskTypes: ['chat', 'json'],
              capabilities: { jsonMode: true, systemPrompt: true, streaming: false, reasoning: false },
              tier: req.body.tier === 'paid' ? 'paid' : 'free',
              contextLimit: 32768,
              maxInputTokens: 16384,
              maxOutputTokens: 2048,
              pricing: { inputPer1MTokensUsd: 0, outputPer1MTokensUsd: 0, currency: 'USD' },
            },
          ],
        },
      },
      { new: true, upsert: true }
    );

    await recordAuditLog({
      req,
      action: 'ai_provider_upserted',
      resource: 'ai_provider',
      resourceId: provider.providerKey,
    });
    res.status(201).json({ success: true, data: sanitizeProviderForResponse(provider) });
  })
);

// 202 & 208 & 209. Update AI provider settings, limits, or emergency disable
aiAdminRouter.patch(
  '/providers/:providerKey',
  requirePermission(PERMISSIONS.AI_MANAGE),
  validateBody(
    z.object({
      displayName: z.string().min(2).max(120).optional(),
      isEnabled: z.boolean().optional(),
      emergencyDisabled: z.boolean().optional(),
      priority: z.number().int().min(1).max(999).optional(),
      baseUrl: z.string().url().optional(),
      tier: z.enum(['free', 'paid', 'mixed']).optional(),
      allowPaidFallback: z.boolean().optional(),
      dailyRequestLimit: z.number().int().min(0).optional(),
      monthlyRequestLimit: z.number().int().min(0).optional(),
      monthlySpendingLimitUsd: z.number().min(0).optional(),
      defaultModel: z.string().min(1).optional(),
      extraConfig: z
        .object({
          accountId: z.string().optional(),
          headers: z.record(z.string(), z.string()).optional(),
        })
        .optional(),
      dataRetentionPolicy: z
        .object({
          zeroDataRetention: z.boolean().optional(),
          privacyCompliant: z.boolean().optional(),
          policyUrl: z.string().url().optional(),
          notes: z.string().max(400).optional(),
        })
        .optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    await ensureAiCatalogBootstrapped();
    if (req.body.baseUrl && !isSafeExternalUrl(req.body.baseUrl)) {
      throw new AppError(400, 'Unsafe or disallowed provider baseUrl', 'UNSAFE_PROVIDER_URL');
    }

    const provider = await AiProviderConfig.findOneAndUpdate(
      { providerKey: req.params.providerKey.toLowerCase() },
      { $set: req.body },
      { new: true }
    );
    if (!provider) throw new AppError(404, 'AI provider not found', 'AI_PROVIDER_NOT_FOUND');

    await recordAuditLog({
      req,
      action: 'ai_provider_updated',
      resource: 'ai_provider',
      resourceId: provider.providerKey,
      after: req.body,
    });
    res.json({ success: true, data: sanitizeProviderForResponse(provider) });
  })
);

// 202 & 209. Live connection test for provider
aiAdminRouter.post(
  '/providers/:providerKey/test',
  requirePermission(PERMISSIONS.AI_MANAGE),
  validateBody(
    z.object({
      keyId: z.string().optional(),
      modelId: z.string().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    await ensureAiCatalogBootstrapped();
    const provider = await AiProviderConfig.findOne({ providerKey: req.params.providerKey.toLowerCase() });
    if (!provider) throw new AppError(404, 'AI provider not found', 'AI_PROVIDER_NOT_FOUND');

    const keyEntry = req.body.keyId
      ? provider.keys.find((k) => k.keyId === req.body.keyId)
      : provider.keys.find((k) => k.isDefault && k.isEnabled) || provider.keys.find((k) => k.isEnabled);

    if (!keyEntry) {
      throw new AppError(400, 'No enabled API key available for this provider', 'AI_KEY_MISSING');
    }

    const plainKey = decryptSecret(keyEntry.encryptedKey);
    const modelToTest = req.body.modelId || provider.defaultModel;
    const adapter = getAiAdapter(provider.adapterType);
    const result = await adapter.testConnection({
      apiKey: plainKey,
      baseUrl: provider.baseUrl,
      model: modelToTest,
      extraConfig: provider.extraConfig as Record<string, unknown>,
    });

    provider.health = {
      status: result.status,
      lastCheckedAt: new Date(),
      lastSuccessAt: result.ok ? new Date() : provider.health?.lastSuccessAt,
      lastErrorAt: result.ok ? provider.health?.lastErrorAt : new Date(),
      lastError: result.ok ? undefined : result.message,
      latencyMs: result.latencyMs,
    };

    keyEntry.healthStatus = result.ok
      ? 'healthy'
      : result.status === 'invalid_api_key'
        ? 'invalid'
        : result.status === 'rate_limited'
          ? 'rate_limited'
          : 'error';
    if (!result.ok) {
      keyEntry.lastError = result.message;
    }
    await provider.save();

    res.json({
      success: true,
      data: {
        providerKey: provider.providerKey,
        modelTested: modelToTest,
        keyMasked: keyEntry.maskedKey,
        ...result,
      },
    });
  })
);

// 202 & 203. Add authorized API key (encrypted at rest, never returned in plaintext)
aiAdminRouter.post(
  '/providers/:providerKey/keys',
  requirePermission(PERMISSIONS.AI_MANAGE),
  validateBody(
    z.object({
      label: z.string().min(2).max(100),
      apiKey: z.string().min(8).max(500),
      tier: z.enum(['free', 'paid']).default('free'),
      isDefault: z.boolean().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    await ensureAiCatalogBootstrapped();
    const provider = await AiProviderConfig.findOne({ providerKey: req.params.providerKey.toLowerCase() });
    if (!provider) throw new AppError(404, 'AI provider not found', 'AI_PROVIDER_NOT_FOUND');

    const keyId = `key_${generateRandomToken(6)}`;
    if (req.body.isDefault) {
      for (const k of provider.keys) k.isDefault = false;
    }

    provider.keys.push({
      keyId,
      label: req.body.label,
      encryptedKey: encryptSecret(req.body.apiKey.trim()),
      maskedKey: maskApiKey(req.body.apiKey),
      source: 'database',
      tier: req.body.tier,
      isEnabled: true,
      isDefault: req.body.isDefault ?? provider.keys.length === 0,
      healthStatus: 'healthy',
      totalRequests: 0,
      failedRequests: 0,
      errorHistory: [],
    });
    await provider.save();

    await recordAuditLog({
      req,
      action: 'ai_provider_key_added',
      resource: 'ai_provider',
      resourceId: provider.providerKey,
      after: { keyId, label: req.body.label, tier: req.body.tier },
    });

    res.status(201).json({ success: true, data: sanitizeProviderForResponse(provider) });
  })
);

// 203. Update or revoke/delete an API key
aiAdminRouter.patch(
  '/providers/:providerKey/keys/:keyId',
  requirePermission(PERMISSIONS.AI_MANAGE),
  validateBody(
    z.object({
      label: z.string().min(2).max(100).optional(),
      isEnabled: z.boolean().optional(),
      isDefault: z.boolean().optional(),
      tier: z.enum(['free', 'paid']).optional(),
      resetHealth: z.boolean().optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    const provider = await AiProviderConfig.findOne({ providerKey: req.params.providerKey.toLowerCase() });
    if (!provider) throw new AppError(404, 'AI provider not found', 'AI_PROVIDER_NOT_FOUND');

    const keyEntry = provider.keys.find((k) => k.keyId === req.params.keyId);
    if (!keyEntry) throw new AppError(404, 'API key entry not found', 'AI_KEY_NOT_FOUND');

    if (req.body.isDefault) {
      for (const k of provider.keys) k.isDefault = false;
      keyEntry.isDefault = true;
    }
    if (req.body.label !== undefined) keyEntry.label = req.body.label;
    if (req.body.isEnabled !== undefined) keyEntry.isEnabled = req.body.isEnabled;
    if (req.body.tier !== undefined) keyEntry.tier = req.body.tier;
    if (req.body.resetHealth) {
      keyEntry.healthStatus = 'healthy';
      keyEntry.cooldownUntil = undefined;
      keyEntry.lastError = undefined;
    }

    await provider.save();
    await recordAuditLog({
      req,
      action: 'ai_provider_key_updated',
      resource: 'ai_provider',
      resourceId: `${provider.providerKey}:${keyEntry.keyId}`,
    });
    res.json({ success: true, data: sanitizeProviderForResponse(provider) });
  })
);

aiAdminRouter.delete(
  '/providers/:providerKey/keys/:keyId',
  requirePermission(PERMISSIONS.AI_MANAGE),
  asyncHandler(async (req, res) => {
    const provider = await AiProviderConfig.findOne({ providerKey: req.params.providerKey.toLowerCase() });
    if (!provider) throw new AppError(404, 'AI provider not found', 'AI_PROVIDER_NOT_FOUND');

    const beforeLen = provider.keys.length;
    provider.keys = provider.keys.filter((k) => k.keyId !== req.params.keyId);
    if (provider.keys.length === beforeLen) {
      throw new AppError(404, 'API key entry not found', 'AI_KEY_NOT_FOUND');
    }
    await provider.save();
    await recordAuditLog({
      req,
      action: 'ai_provider_key_deleted',
      resource: 'ai_provider',
      resourceId: `${provider.providerKey}:${req.params.keyId}`,
    });
    res.json({ success: true, data: sanitizeProviderForResponse(provider) });
  })
);

// 204. Manage Models for a Provider (enable/disable, default, limits, pricing)
aiAdminRouter.put(
  '/providers/:providerKey/models',
  requirePermission(PERMISSIONS.AI_MANAGE),
  validateBody(
    z.object({
      modelId: z.string().min(1).max(160),
      displayName: z.string().min(1).max(160).optional(),
      isEnabled: z.boolean().optional(),
      isDefault: z.boolean().optional(),
      taskTypes: z.array(z.string()).optional(),
      capabilities: z
        .object({
          jsonMode: z.boolean().optional(),
          systemPrompt: z.boolean().optional(),
          streaming: z.boolean().optional(),
          reasoning: z.boolean().optional(),
        })
        .optional(),
      tier: z.enum(['free', 'paid']).optional(),
      contextLimit: z.number().int().min(512).optional(),
      maxInputTokens: z.number().int().min(128).optional(),
      maxOutputTokens: z.number().int().min(64).optional(),
      pricing: z
        .object({
          inputPer1MTokensUsd: z.number().min(0),
          outputPer1MTokensUsd: z.number().min(0),
          currency: z.string().default('USD'),
        })
        .optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    await ensureAiCatalogBootstrapped();
    const provider = await AiProviderConfig.findOne({ providerKey: req.params.providerKey.toLowerCase() });
    if (!provider) throw new AppError(404, 'AI provider not found', 'AI_PROVIDER_NOT_FOUND');

    if (req.body.isDefault) {
      for (const m of provider.models) m.isDefault = false;
      provider.defaultModel = req.body.modelId;
    }

    const idx = provider.models.findIndex((m) => m.modelId === req.body.modelId);
    if (idx === -1) {
      provider.models.push({
        modelId: req.body.modelId,
        displayName: req.body.displayName || req.body.modelId,
        isEnabled: req.body.isEnabled ?? true,
        isDefault: req.body.isDefault ?? false,
        taskTypes: req.body.taskTypes || ['chat'],
        capabilities: {
          jsonMode: req.body.capabilities?.jsonMode ?? true,
          systemPrompt: req.body.capabilities?.systemPrompt ?? true,
          streaming: req.body.capabilities?.streaming ?? false,
          reasoning: req.body.capabilities?.reasoning ?? false,
        },
        tier: req.body.tier || 'free',
        contextLimit: req.body.contextLimit || 32768,
        maxInputTokens: req.body.maxInputTokens || 16384,
        maxOutputTokens: req.body.maxOutputTokens || 2048,
        pricing: req.body.pricing || { inputPer1MTokensUsd: 0, outputPer1MTokensUsd: 0, currency: 'USD' },
      });
    } else {
      const target = provider.models[idx];
      if (req.body.displayName !== undefined) target.displayName = req.body.displayName;
      if (req.body.isEnabled !== undefined) target.isEnabled = req.body.isEnabled;
      if (req.body.isDefault !== undefined) target.isDefault = req.body.isDefault;
      if (req.body.taskTypes !== undefined) target.taskTypes = req.body.taskTypes;
      if (req.body.tier !== undefined) target.tier = req.body.tier;
      if (req.body.contextLimit !== undefined) target.contextLimit = req.body.contextLimit;
      if (req.body.maxInputTokens !== undefined) target.maxInputTokens = req.body.maxInputTokens;
      if (req.body.maxOutputTokens !== undefined) target.maxOutputTokens = req.body.maxOutputTokens;
      if (req.body.pricing !== undefined) target.pricing = req.body.pricing;
      if (req.body.capabilities) {
        target.capabilities = {
          ...target.capabilities,
          ...req.body.capabilities,
        };
      }
    }

    await provider.save();
    await recordAuditLog({
      req,
      action: 'ai_model_upserted',
      resource: 'ai_provider',
      resourceId: `${provider.providerKey}:${req.body.modelId}`,
    });
    res.json({ success: true, data: sanitizeProviderForResponse(provider) });
  })
);

aiAdminRouter.post(
  '/providers/:providerKey/models/:modelId/test',
  requirePermission(PERMISSIONS.AI_MANAGE),
  asyncHandler(async (req, res) => {
    const provider = await AiProviderConfig.findOne({ providerKey: req.params.providerKey.toLowerCase() });
    if (!provider) throw new AppError(404, 'AI provider not found', 'AI_PROVIDER_NOT_FOUND');

    const modelEntry = provider.models.find((m) => m.modelId === req.params.modelId);
    if (!modelEntry) throw new AppError(404, 'Model not found on provider', 'AI_MODEL_NOT_FOUND');

    const keyEntry = provider.keys.find((k) => k.isDefault && k.isEnabled) || provider.keys.find((k) => k.isEnabled);
    if (!keyEntry) throw new AppError(400, 'No enabled API key available', 'AI_KEY_MISSING');

    const adapter = getAiAdapter(provider.adapterType);
    const result = await adapter.testConnection({
      apiKey: decryptSecret(keyEntry.encryptedKey),
      baseUrl: provider.baseUrl,
      model: modelEntry.modelId,
      extraConfig: provider.extraConfig as Record<string, unknown>,
    });

    modelEntry.lastTestedAt = new Date();
    modelEntry.lastTestSuccess = result.ok;
    modelEntry.lastTestMessage = result.message;
    await provider.save();

    res.json({ success: true, data: { modelId: modelEntry.modelId, ...result } });
  })
);

// 210 & 211. Feature-to-Provider Mapping & Prompt Management
aiAdminRouter.get(
  '/features',
  requirePermission(PERMISSIONS.AI_READ),
  asyncHandler(async (_req, res) => {
    await ensureAiCatalogBootstrapped();
    const features = await AiFeatureMapping.find().sort({ featureKey: 1 }).lean();
    res.json({ success: true, data: features });
  })
);

aiAdminRouter.put(
  '/features/:featureKey',
  requirePermission(PERMISSIONS.AI_MANAGE),
  validateBody(
    z.object({
      isEnabled: z.boolean().optional(),
      routingStrategy: z.enum(['cost_optimized', 'balanced', 'quality_first', 'explicit']).optional(),
      defaultProvider: z.string().min(1).optional(),
      defaultModel: z.string().min(1).optional(),
      fallbackChain: z.array(z.object({ providerKey: z.string(), modelId: z.string() })).optional(),
      allowPaidTier: z.boolean().optional(),
      cacheTtlSeconds: z.number().int().min(0).max(86400).optional(),
      privacyMaskPii: z.boolean().optional(),
      systemPrompt: z.string().min(5).max(8000).optional(),
      userPromptTemplate: z.string().min(5).max(8000).optional(),
      responseFormat: z.enum(['json', 'text']).optional(),
      modelParameters: z
        .object({
          temperature: z.number().min(0).max(2).optional(),
          maxOutputTokens: z.number().int().min(32).max(32768).optional(),
          topP: z.number().min(0).max(1).optional(),
        })
        .optional(),
      note: z.string().max(300).optional(),
    })
  ),
  asyncHandler(async (req, res) => {
    await ensureAiCatalogBootstrapped();
    const feature = await AiFeatureMapping.findOne({
      featureKey: req.params.featureKey as IAiFeatureMapping['featureKey'],
    });
    if (!feature) throw new AppError(404, 'AI feature mapping not found', 'AI_FEATURE_NOT_FOUND');

    const promptChanged =
      (req.body.systemPrompt !== undefined && req.body.systemPrompt !== feature.systemPrompt) ||
      (req.body.userPromptTemplate !== undefined && req.body.userPromptTemplate !== feature.userPromptTemplate) ||
      (req.body.responseFormat !== undefined && req.body.responseFormat !== feature.responseFormat) ||
      req.body.modelParameters !== undefined;

    if (req.body.isEnabled !== undefined) feature.isEnabled = req.body.isEnabled;
    if (req.body.routingStrategy !== undefined) feature.routingStrategy = req.body.routingStrategy;
    if (req.body.defaultProvider !== undefined) feature.defaultProvider = req.body.defaultProvider;
    if (req.body.defaultModel !== undefined) feature.defaultModel = req.body.defaultModel;
    if (req.body.fallbackChain !== undefined) feature.fallbackChain = req.body.fallbackChain;
    if (req.body.allowPaidTier !== undefined) feature.allowPaidTier = req.body.allowPaidTier;
    if (req.body.cacheTtlSeconds !== undefined) feature.cacheTtlSeconds = req.body.cacheTtlSeconds;
    if (req.body.privacyMaskPii !== undefined) feature.privacyMaskPii = req.body.privacyMaskPii;
    if (req.body.systemPrompt !== undefined) feature.systemPrompt = req.body.systemPrompt;
    if (req.body.userPromptTemplate !== undefined) feature.userPromptTemplate = req.body.userPromptTemplate;
    if (req.body.responseFormat !== undefined) {
      feature.responseFormat = req.body.responseFormat;
      feature.requireJson = req.body.responseFormat === 'json';
    }
    if (req.body.modelParameters !== undefined) {
      feature.modelParameters = { ...feature.modelParameters, ...req.body.modelParameters };
    }

    if (promptChanged) {
      const nextVersion = (feature.activePromptVersion || 1) + 1;
      feature.activePromptVersion = nextVersion;
      feature.promptHistory.push({
        version: nextVersion,
        systemPrompt: feature.systemPrompt,
        userPromptTemplate: feature.userPromptTemplate,
        responseFormat: feature.responseFormat,
        modelParameters: feature.modelParameters as Record<string, unknown>,
        note: req.body.note || `Updated to v${nextVersion}`,
        updatedBy: req.auth!.userId as unknown as typeof feature.promptHistory[0]['updatedBy'],
        updatedAt: new Date(),
      });
    }

    await feature.save();
    await recordAuditLog({
      req,
      action: 'ai_feature_updated',
      resource: 'ai_feature',
      resourceId: feature.featureKey,
    });
    res.json({ success: true, data: feature });
  })
);

// 211. Rollback prompt template to earlier version
aiAdminRouter.post(
  '/features/:featureKey/prompts/rollback/:version',
  requirePermission(PERMISSIONS.AI_MANAGE),
  asyncHandler(async (req, res) => {
    const version = Number.parseInt(req.params.version, 10);
    const feature = await AiFeatureMapping.findOne({
      featureKey: req.params.featureKey as IAiFeatureMapping['featureKey'],
    });
    if (!feature) throw new AppError(404, 'AI feature mapping not found', 'AI_FEATURE_NOT_FOUND');

    const snapshot = feature.promptHistory.find((h) => h.version === version);
    if (!snapshot) throw new AppError(404, 'Prompt version not found', 'PROMPT_VERSION_NOT_FOUND');

    const nextVersion = (feature.activePromptVersion || 1) + 1;
    feature.systemPrompt = snapshot.systemPrompt;
    feature.userPromptTemplate = snapshot.userPromptTemplate;
    feature.responseFormat = snapshot.responseFormat;
    feature.requireJson = snapshot.responseFormat === 'json';
    if (snapshot.modelParameters) {
      feature.modelParameters = snapshot.modelParameters as typeof feature.modelParameters;
    }
    feature.activePromptVersion = nextVersion;
    feature.promptHistory.push({
      version: nextVersion,
      systemPrompt: feature.systemPrompt,
      userPromptTemplate: feature.userPromptTemplate,
      responseFormat: feature.responseFormat,
      modelParameters: feature.modelParameters as Record<string, unknown>,
      note: `Rollback to v${version}`,
      updatedBy: req.auth!.userId as unknown as typeof feature.promptHistory[0]['updatedBy'],
      updatedAt: new Date(),
    });

    await feature.save();
    await recordAuditLog({
      req,
      action: 'ai_prompt_rollback',
      resource: 'ai_feature',
      resourceId: `${feature.featureKey}:v${version}`,
    });
    res.json({ success: true, data: feature });
  })
);

// 207. Usage, Quota & Cost Monitoring
aiAdminRouter.get(
  '/usage',
  requirePermission(PERMISSIONS.AI_READ),
  asyncHandler(async (req, res) => {
    const days = Math.min(90, Math.max(1, Number.parseInt(String(req.query.days || '30'), 10)));
    const from = new Date(Date.now() - days * 86_400_000);
    const match: Record<string, unknown> = { createdAt: { $gte: from } };
    if (req.query.providerKey) match.providerKey = String(req.query.providerKey);
    if (req.query.featureKey) match.featureKey = String(req.query.featureKey);

    const [byModel, exactVsEstimated, recentLogs] = await Promise.all([
      AiUsageLog.aggregate([
        { $match: match },
        {
          $group: {
            _id: { providerKey: '$providerKey', modelId: '$modelId', tier: '$tier' },
            requests: { $sum: 1 },
            successes: { $sum: { $cond: ['$success', 1, 0] } },
            failures: { $sum: { $cond: ['$success', 0, 1] } },
            inputTokens: { $sum: '$inputTokens' },
            outputTokens: { $sum: '$outputTokens' },
            estimatedCostUsd: { $sum: '$estimatedCostUsd' },
          },
        },
      ]),
      AiUsageLog.aggregate([
        { $match: match },
        {
          $group: {
            _id: '$isEstimatedUsage',
            count: { $sum: 1 },
            totalTokens: { $sum: { $add: ['$inputTokens', '$outputTokens'] } },
          },
        },
      ]),
      AiUsageLog.find(match).sort({ createdAt: -1 }).limit(50).lean(),
    ]);

    res.json({
      success: true,
      data: {
        periodDays: days,
        byModel: byModel.map((m) => ({ ...m._id, ...m, _id: undefined })),
        usageAccuracyBreakdown: exactVsEstimated.map((e) => ({
          mode: e._id ? 'estimated' : 'exact_from_provider',
          requests: e.count,
          totalTokens: e.totalTokens,
        })),
        recentLogs,
      },
    });
  })
);

// 212. Background AI Task Queue Management
aiAdminRouter.get(
  '/queue',
  requirePermission(PERMISSIONS.AI_READ),
  asyncHandler(async (req, res) => {
    const filter: Record<string, unknown> = {};
    if (req.query.status) filter.status = String(req.query.status);
    const jobs = await AiTaskQueue.find(filter).sort({ createdAt: -1 }).limit(50).lean();
    res.json({ success: true, data: jobs });
  })
);

aiAdminRouter.post(
  '/queue/sweep',
  requirePermission(PERMISSIONS.AI_MANAGE),
  asyncHandler(async (_req, res) => {
    const processed = await runAiTaskQueueSweep();
    res.json({ success: true, data: { processed } });
  })
);

aiAdminRouter.post(
  '/queue/:id/retry',
  requirePermission(PERMISSIONS.AI_MANAGE),
  asyncHandler(async (req, res) => {
    const job = await AiTaskQueue.findById(req.params.id);
    if (!job) throw new AppError(404, 'AI queue job not found', 'JOB_NOT_FOUND');
    job.status = 'queued';
    job.attempts = 0;
    job.nextRetryAt = undefined;
    job.lastError = undefined;
    await job.save();
    res.json({ success: true, data: job });
  })
);
