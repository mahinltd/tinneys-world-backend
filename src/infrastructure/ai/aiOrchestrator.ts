import crypto from 'node:crypto';
import { env } from '../../config/env';
import { AppError } from '../../middleware/errorHandler';
import {
  AiFeatureMapping,
  AiProviderConfig,
  AiUsageLog,
  type IAiFeatureMapping,
  type IAiProviderConfig,
} from '../../models/AiSystem';
import {
  calculateEstimatedCostUsd,
  interpolatePromptTemplate,
  redactSensitiveData,
  selectEligibleRouteCandidates,
  type AiTaskType,
  type PolicyProviderInfo,
  type ProviderUsageSnapshot,
} from '../../utils/aiPolicy';
import { decryptSecret, generateRandomToken } from '../../utils/security';
import { cacheGet, cacheSet } from '../redis/client';
import { AiAdapterError, getAiAdapter } from './adapters';
import { ensureAiCatalogBootstrapped } from './providerCatalog';

export interface ExecuteAiTaskParams {
  featureKey: IAiFeatureMapping['featureKey'];
  taskType: AiTaskType;
  variables: Record<string, string | number | boolean | undefined>;
  requireJson?: boolean;
  geminiSchema?: Record<string, unknown>;
  bypassCache?: boolean;
  explicitProvider?: string;
  explicitModel?: string;
}

export interface ExecuteAiTaskResult {
  text: string;
  parsedJson?: Record<string, unknown>;
  providerKey: string;
  modelId: string;
  tier: 'free' | 'paid';
  fallbackUsed: boolean;
  cacheHit: boolean;
  redactedCount: number;
  usage: {
    inputTokens: number;
    outputTokens: number;
    isEstimatedUsage: boolean;
    estimatedCostUsd: number;
  };
}

function getDateKeys(now = new Date()): { dateKey: string; monthKey: string } {
  const iso = now.toISOString();
  return {
    dateKey: iso.slice(0, 10),
    monthKey: iso.slice(0, 7),
  };
}

function safeParseJsonObject(raw: string): Record<string, unknown> | undefined {
  const cleaned = raw
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/i, '')
    .trim();
  if (!cleaned) return undefined;
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
    return undefined;
  } catch {
    // Attempt extracting first {...} JSON block if model wrapped explanation around JSON
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        const sliced = JSON.parse(cleaned.slice(start, end + 1));
        if (sliced && typeof sliced === 'object') return sliced as Record<string, unknown>;
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
}

async function getUsageSnapshotsForPeriod(dateKey: string, monthKey: string): Promise<Record<string, ProviderUsageSnapshot>> {
  const rows = await AiUsageLog.aggregate([
    { $match: { monthKey, cacheHit: false } },
    {
      $group: {
        _id: '$providerKey',
        monthlyRequests: { $sum: 1 },
        monthlySpendUsd: { $sum: '$estimatedCostUsd' },
        dailyRequests: {
          $sum: { $cond: [{ $eq: ['$dateKey', dateKey] }, 1, 0] },
        },
      },
    },
  ]);

  const map: Record<string, ProviderUsageSnapshot> = {};
  for (const r of rows) {
    map[String(r._id)] = {
      dailyRequests: Number(r.dailyRequests || 0),
      monthlyRequests: Number(r.monthlyRequests || 0),
      monthlySpendUsd: Number(r.monthlySpendUsd || 0),
    };
  }
  return map;
}

function toPolicyProvider(doc: IAiProviderConfig): PolicyProviderInfo {
  return {
    providerKey: doc.providerKey,
    adapterType: doc.adapterType,
    isEnabled: doc.isEnabled,
    emergencyDisabled: doc.emergencyDisabled,
    priority: doc.priority,
    tier: doc.tier,
    allowPaidFallback: doc.allowPaidFallback,
    dailyRequestLimit: doc.dailyRequestLimit,
    monthlyRequestLimit: doc.monthlyRequestLimit,
    monthlySpendingLimitUsd: doc.monthlySpendingLimitUsd,
    defaultModel: doc.defaultModel,
    keys: doc.keys.map((k) => ({
      keyId: k.keyId,
      tier: k.tier,
      isEnabled: k.isEnabled,
      isDefault: k.isDefault,
      healthStatus: k.healthStatus,
      cooldownUntil: k.cooldownUntil,
    })),
    models: doc.models.map((m) => ({
      modelId: m.modelId,
      isEnabled: m.isEnabled,
      isDefault: m.isDefault,
      tier: m.tier,
      taskTypes: m.taskTypes || [],
      capabilities: m.capabilities || {
        jsonMode: true,
        systemPrompt: true,
        streaming: false,
        reasoning: false,
      },
      pricing: {
        inputPer1MTokensUsd: m.pricing?.inputPer1MTokensUsd || 0,
        outputPer1MTokensUsd: m.pricing?.outputPer1MTokensUsd || 0,
      },
    })),
  };
}

export async function executeAiTask(params: ExecuteAiTaskParams): Promise<ExecuteAiTaskResult> {
  await ensureAiCatalogBootstrapped();

  const [feature, providers] = await Promise.all([
    AiFeatureMapping.findOne({ featureKey: params.featureKey }).lean(),
    AiProviderConfig.find().sort({ priority: 1 }),
  ]);

  if (!feature || !feature.isEnabled) {
    throw new AppError(503, `AI feature "${params.featureKey}" is disabled`, 'AI_FEATURE_DISABLED');
  }

  // 1. Privacy & PII Redaction (Section 213)
  let redactedCount = 0;
  let safeVars = params.variables;
  if (feature.privacyMaskPii !== false) {
    const redaction = redactSensitiveData(params.variables);
    safeVars = redaction.sanitized;
    redactedCount = redaction.redactedCount;
  }

  const systemPrompt = interpolatePromptTemplate(feature.systemPrompt, safeVars);
  const userPrompt = interpolatePromptTemplate(feature.userPromptTemplate, safeVars);
  const requireJson = params.requireJson ?? feature.requireJson;

  // 2. Redis / Memory Cache lookup (Section 212)
  const ttlSeconds = feature.cacheTtlSeconds ?? env.ai.cacheTtlSeconds;
  const cacheHash = crypto
    .createHash('sha256')
    .update(JSON.stringify({ f: params.featureKey, sp: systemPrompt, up: userPrompt, json: requireJson, ep: params.explicitProvider, em: params.explicitModel }))
    .digest('hex')
    .slice(0, 24);
  const cacheKey = `ai:cache:${params.featureKey}:${cacheHash}`;

  if (!params.bypassCache && ttlSeconds > 0) {
    const cached = await cacheGet<ExecuteAiTaskResult>(cacheKey);
    if (cached) {
      return { ...cached, cacheHit: true };
    }
  }

  const { dateKey, monthKey } = getDateKeys();
  const usageByProvider = await getUsageSnapshotsForPeriod(dateKey, monthKey);

  const candidates = selectEligibleRouteCandidates({
    providers: providers.map(toPolicyProvider),
    usageByProvider,
    defaultProvider: params.explicitProvider || feature.defaultProvider,
    defaultModel: params.explicitModel || feature.defaultModel,
    fallbackChain: params.explicitProvider ? [] : feature.fallbackChain,
    routingStrategy: params.explicitProvider ? 'explicit' : feature.routingStrategy,
    taskType: params.taskType,
    requireJson,
    featureAllowPaidTier: feature.allowPaidTier,
  });

  if (candidates.length === 0) {
    throw new AppError(
      503,
      'No active AI provider with available quota and valid API key is configured.',
      'AI_NOT_CONFIGURED'
    );
  }

  const requestId = generateRandomToken(8);
  const usageExpiresAt = new Date(Date.now() + 180 * 86_400_000);
  const providerDocMap = new Map(providers.map((p) => [p.providerKey, p]));

  let firstAttemptedProvider: string | undefined;
  let lastErrorMessage = 'All eligible AI providers failed';

  for (const candidate of candidates) {
    const providerDoc = providerDocMap.get(candidate.providerKey);
    if (!providerDoc) continue;
    const adapter = getAiAdapter(candidate.adapterType);

    for (const keyId of candidate.keyIds) {
      const keyEntry = providerDoc.keys.find((k) => k.keyId === keyId);
      if (!keyEntry) continue;
      const decryptedKey = decryptSecret(keyEntry.encryptedKey);
      if (!decryptedKey) continue;

      if (!firstAttemptedProvider) firstAttemptedProvider = candidate.providerKey;
      const isFallback = firstAttemptedProvider !== candidate.providerKey;
      const started = Date.now();

      try {
        const result = await adapter.generate({
          apiKey: decryptedKey,
          baseUrl: providerDoc.baseUrl,
          extraConfig: providerDoc.extraConfig as Record<string, unknown>,
          request: {
            model: candidate.modelId,
            systemPrompt,
            userPrompt,
            requireJson: requireJson && candidate.jsonMode,
            geminiSchema: candidate.providerKey === 'gemini' ? params.geminiSchema : undefined,
            temperature: feature.modelParameters?.temperature,
            maxOutputTokens: feature.modelParameters?.maxOutputTokens,
          },
        });

        const parsedJson = requireJson ? safeParseJsonObject(result.text) : undefined;
        if (requireJson && !parsedJson) {
          throw new AiAdapterError('Model returned malformed JSON payload', 502, 'provider_error');
        }

        const costUsd = calculateEstimatedCostUsd(
          result.inputTokens,
          result.outputTokens,
          candidate.pricing,
          candidate.modelTier
        );
        const latencyMs = Date.now() - started;

        // Update key & provider health telemetry
        keyEntry.totalRequests += 1;
        keyEntry.healthStatus = 'healthy';
        keyEntry.lastUsedAt = new Date();
        keyEntry.cooldownUntil = undefined;
        providerDoc.health = {
          status: 'connected',
          lastCheckedAt: new Date(),
          lastSuccessAt: new Date(),
          latencyMs,
        };
        if (result.rateLimitInfo) {
          providerDoc.rateLimitInfo = {
            ...providerDoc.rateLimitInfo,
            ...result.rateLimitInfo,
          };
        }
        await providerDoc.save().catch(() => {});

        await AiUsageLog.create({
          requestId,
          featureKey: params.featureKey,
          providerKey: candidate.providerKey,
          modelId: candidate.modelId,
          keyId: keyEntry.keyId,
          tier: candidate.modelTier,
          success: true,
          isFallback,
          fallbackFromProvider: isFallback ? firstAttemptedProvider : undefined,
          cacheHit: false,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          isEstimatedUsage: result.isEstimatedUsage,
          estimatedCostUsd: costUsd,
          latencyMs,
          dateKey,
          monthKey,
          expiresAt: usageExpiresAt,
        }).catch(() => {});

        const responsePayload: ExecuteAiTaskResult = {
          text: result.text,
          parsedJson,
          providerKey: candidate.providerKey,
          modelId: candidate.modelId,
          tier: candidate.modelTier,
          fallbackUsed: isFallback,
          cacheHit: false,
          redactedCount,
          usage: {
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            isEstimatedUsage: result.isEstimatedUsage,
            estimatedCostUsd: costUsd,
          },
        };

        if (ttlSeconds > 0) {
          await cacheSet(cacheKey, responsePayload, ttlSeconds).catch(() => {});
        }

        return responsePayload;
      } catch (err) {
        const latencyMs = Date.now() - started;
        const msg = err instanceof Error ? err.message : 'Unknown AI provider error';
        const adapterErr = err instanceof AiAdapterError ? err : null;
        lastErrorMessage = `[${candidate.providerKey}/${candidate.modelId}] ${msg}`;

        keyEntry.totalRequests += 1;
        keyEntry.failedRequests += 1;
        keyEntry.lastUsedAt = new Date();
        keyEntry.lastError = msg;
        keyEntry.errorHistory = [
          { message: msg, statusCode: adapterErr?.statusCode, at: new Date() },
          ...(keyEntry.errorHistory || []),
        ].slice(0, 10);

        if (adapterErr?.errorType === 'invalid_api_key') {
          keyEntry.healthStatus = 'invalid';
          providerDoc.health = {
            status: 'invalid_api_key',
            lastCheckedAt: new Date(),
            lastErrorAt: new Date(),
            lastError: msg,
            latencyMs,
          };
        } else if (adapterErr?.errorType === 'rate_limited') {
          keyEntry.healthStatus = 'rate_limited';
          keyEntry.cooldownUntil = new Date(Date.now() + (adapterErr.retryAfterSeconds || 60) * 1000);
          providerDoc.health = {
            status: 'rate_limited',
            lastCheckedAt: new Date(),
            lastErrorAt: new Date(),
            lastError: msg,
            latencyMs,
          };
        } else {
          providerDoc.health = {
            status: adapterErr?.errorType === 'temporarily_unavailable' ? 'temporarily_unavailable' : 'provider_error',
            lastCheckedAt: new Date(),
            lastErrorAt: new Date(),
            lastError: msg,
            latencyMs,
          };
        }

        providerDoc.errorLog = [
          {
            message: msg,
            code: adapterErr?.errorType || 'provider_error',
            statusCode: adapterErr?.statusCode,
            keyLabel: keyEntry.label,
            timestamp: new Date(),
          },
          ...(providerDoc.errorLog || []),
        ].slice(0, 30);

        await providerDoc.save().catch(() => {});

        await AiUsageLog.create({
          requestId,
          featureKey: params.featureKey,
          providerKey: candidate.providerKey,
          modelId: candidate.modelId,
          keyId: keyEntry.keyId,
          tier: candidate.modelTier,
          success: false,
          isFallback,
          fallbackFromProvider: isFallback ? firstAttemptedProvider : undefined,
          cacheHit: false,
          inputTokens: 0,
          outputTokens: 0,
          isEstimatedUsage: true,
          estimatedCostUsd: 0,
          latencyMs,
          errorCode: adapterErr?.errorType || 'provider_error',
          errorMessage: msg.slice(0, 500),
          dateKey,
          monthKey,
          expiresAt: usageExpiresAt,
        }).catch(() => {});
      }
    }
  }

  throw new AppError(502, `AI upstream failed across providers: ${lastErrorMessage}`, 'AI_UPSTREAM_ERROR');
}
