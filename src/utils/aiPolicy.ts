export type AiTaskType =
  | 'search'
  | 'recommendation'
  | 'support'
  | 'description'
  | 'sentiment'
  | 'insights'
  | 'category_assistant'
  | 'reasoning'
  | 'chat'
  | 'json';

export type RoutingStrategy = 'cost_optimized' | 'balanced' | 'quality_first' | 'explicit';

export interface PolicyKeyInfo {
  keyId: string;
  tier: 'free' | 'paid';
  isEnabled: boolean;
  isDefault: boolean;
  healthStatus: 'healthy' | 'rate_limited' | 'invalid' | 'expired' | 'error';
  cooldownUntil?: Date | string | null;
}

export interface PolicyModelInfo {
  modelId: string;
  isEnabled: boolean;
  isDefault: boolean;
  tier: 'free' | 'paid';
  taskTypes: string[];
  capabilities: {
    jsonMode: boolean;
    systemPrompt: boolean;
    streaming: boolean;
    reasoning: boolean;
  };
  pricing: {
    inputPer1MTokensUsd: number;
    outputPer1MTokensUsd: number;
  };
}

export interface PolicyProviderInfo {
  providerKey: string;
  adapterType: string;
  isEnabled: boolean;
  emergencyDisabled: boolean;
  priority: number;
  tier: 'free' | 'paid' | 'mixed';
  allowPaidFallback: boolean;
  dailyRequestLimit: number;
  monthlyRequestLimit: number;
  monthlySpendingLimitUsd: number;
  defaultModel: string;
  keys: PolicyKeyInfo[];
  models: PolicyModelInfo[];
}

export interface ProviderUsageSnapshot {
  dailyRequests: number;
  monthlyRequests: number;
  monthlySpendUsd: number;
}

export interface RouteCandidate {
  providerKey: string;
  adapterType: string;
  modelId: string;
  modelTier: 'free' | 'paid';
  jsonMode: boolean;
  pricing: { inputPer1MTokensUsd: number; outputPer1MTokensUsd: number };
  keyIds: string[];
  reason: string;
}

const SENSITIVE_FIELD_NAMES = new Set([
  'password',
  'pass',
  'pin',
  'secret',
  'token',
  'apikey',
  'api_key',
  'authorization',
  'cardnumber',
  'card_number',
  'cvv',
  'cvc',
  'bkashpin',
  'nagadpin',
  'privatekey',
  'private_key',
  'refreshtoken',
  'accesstoken',
]);

/**
 * Redacts PII (Bangladesh phone numbers, emails, payment/card digits, street addresses)
 * and secrets/API keys before any prompt leaves Tinney's World servers (Section 213).
 */
export function redactSensitiveText(text: string): {
  sanitized: string;
  redactedCount: number;
  redactedTypes: string[];
} {
  let sanitized = text;
  let redactedCount = 0;
  const types = new Set<string>();

  const replaceWithTag = (regex: RegExp, tag: string, typeLabel: string) => {
    sanitized = sanitized.replace(regex, () => {
      redactedCount += 1;
      types.add(typeLabel);
      return tag;
    });
  };

  // Known API key & bearer token prefixes
  replaceWithTag(
    /\b(?:AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z_-]{16,}|gsk_[0-9A-Za-z_-]{16,}|nvapi-[0-9A-Za-z_-]{16,})\b/g,
    '[REDACTED_SECRET]',
    'api_secret'
  );
  replaceWithTag(/\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi, 'Bearer [REDACTED_TOKEN]', 'auth_token');

  // Emails
  replaceWithTag(
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    '[REDACTED_EMAIL]',
    'email'
  );

  // Bangladesh mobile numbers (+8801..., 8801..., 013-019...)
  replaceWithTag(
    /(?:\+?88)?01[3-9]\d{2}[-\s]?\d{6}\b/g,
    '[REDACTED_PHONE]',
    'phone'
  );

  // Payment card / long account numbers (13 to 19 digits with optional spaces/dashes)
  replaceWithTag(
    /\b(?:\d[ -]*?){13,19}\b/g,
    '[REDACTED_PAYMENT_NO]',
    'payment_number'
  );

  return {
    sanitized,
    redactedCount,
    redactedTypes: Array.from(types),
  };
}

export function redactSensitiveData<T>(value: T): {
  sanitized: T;
  redactedCount: number;
  redactedTypes: string[];
} {
  let totalCount = 0;
  const typeSet = new Set<string>();

  function walk(node: unknown): unknown {
    if (typeof node === 'string') {
      const res = redactSensitiveText(node);
      totalCount += res.redactedCount;
      res.redactedTypes.forEach((t) => typeSet.add(t));
      return res.sanitized;
    }
    if (Array.isArray(node)) {
      return node.map(walk);
    }
    if (node && typeof node === 'object' && !(node instanceof Date)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        const lower = k.toLowerCase();
        if (SENSITIVE_FIELD_NAMES.has(lower)) {
          totalCount += 1;
          typeSet.add('sensitive_field');
          out[k] = '[REDACTED]';
          continue;
        }
        if (lower === 'fulladdress' || lower === 'streetaddress' || lower === 'houseorroad') {
          totalCount += 1;
          typeSet.add('address');
          out[k] = '[REDACTED_ADDRESS]';
          continue;
        }
        out[k] = walk(v);
      }
      return out;
    }
    return node;
  }

  return {
    sanitized: walk(value) as T,
    redactedCount: totalCount,
    redactedTypes: Array.from(typeSet),
  };
}

export function maskApiKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '••••';
  return `${trimmed.slice(0, 3)}••••${trimmed.slice(-4)}`;
}

export function estimateTokenCount(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

export function calculateEstimatedCostUsd(
  inputTokens: number,
  outputTokens: number,
  pricing: { inputPer1MTokensUsd?: number; outputPer1MTokensUsd?: number },
  tier: 'free' | 'paid'
): number {
  if (tier === 'free') return 0;
  const inRate = pricing.inputPer1MTokensUsd || 0;
  const outRate = pricing.outputPer1MTokensUsd || 0;
  const cost = (inputTokens / 1_000_000) * inRate + (outputTokens / 1_000_000) * outRate;
  return Number(cost.toFixed(6));
}

export function interpolatePromptTemplate(
  template: string,
  vars: Record<string, string | number | boolean | undefined>
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => String(vars[key] ?? ''));
}

export function filterHealthyKeys(
  keys: PolicyKeyInfo[],
  allowPaidKeys: boolean,
  now = new Date()
): PolicyKeyInfo[] {
  const usable = keys.filter((k) => {
    if (!k.isEnabled) return false;
    if (k.tier === 'paid' && !allowPaidKeys) return false;
    if (k.healthStatus === 'invalid' || k.healthStatus === 'expired') return false;
    if (k.healthStatus === 'rate_limited' && k.cooldownUntil) {
      const until = new Date(k.cooldownUntil);
      if (until.getTime() > now.getTime()) return false;
    }
    return true;
  });

  // Sort default healthy keys first, then free before paid (when free is available)
  return usable.sort((a, b) => {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    if (a.tier !== b.tier) return a.tier === 'free' ? -1 : 1;
    if (a.healthStatus !== b.healthStatus) return a.healthStatus === 'healthy' ? -1 : 1;
    return 0;
  });
}

export function selectEligibleRouteCandidates(params: {
  providers: PolicyProviderInfo[];
  usageByProvider: Record<string, ProviderUsageSnapshot>;
  defaultProvider?: string;
  defaultModel?: string;
  fallbackChain?: Array<{ providerKey: string; modelId: string }>;
  routingStrategy?: RoutingStrategy;
  taskType?: AiTaskType;
  requireJson?: boolean;
  featureAllowPaidTier?: boolean;
  now?: Date;
}): RouteCandidate[] {
  const now = params.now || new Date();
  const providerMap = new Map(params.providers.map((p) => [p.providerKey, p]));
  const candidates: RouteCandidate[] = [];
  const seen = new Set<string>();

  const tryAddCandidate = (provider: PolicyProviderInfo, requestedModelId: string | undefined, reason: string) => {
    if (!provider.isEnabled || provider.emergencyDisabled) return;

    const usage = params.usageByProvider[provider.providerKey] || {
      dailyRequests: 0,
      monthlyRequests: 0,
      monthlySpendUsd: 0,
    };

    if (provider.dailyRequestLimit > 0 && usage.dailyRequests >= provider.dailyRequestLimit) {
      return;
    }
    if (provider.monthlyRequestLimit > 0 && usage.monthlyRequests >= provider.monthlyRequestLimit) {
      return;
    }

    const freeQuotaRemaining =
      (provider.dailyRequestLimit === 0 || usage.dailyRequests < provider.dailyRequestLimit) &&
      (provider.monthlyRequestLimit === 0 || usage.monthlyRequests < provider.monthlyRequestLimit);

    const paidAllowed =
      Boolean(params.featureAllowPaidTier) &&
      provider.allowPaidFallback &&
      (provider.monthlySpendingLimitUsd === 0 || usage.monthlySpendUsd < provider.monthlySpendingLimitUsd);

    const eligibleModels = provider.models.filter((m) => {
      if (!m.isEnabled) return false;
      if (m.tier === 'paid' && !paidAllowed) return false;
      if (m.tier === 'free' && !freeQuotaRemaining) return false;
      return true;
    });

    if (eligibleModels.length === 0) return;

    let chosenModel: PolicyModelInfo | undefined;
    if (requestedModelId) {
      chosenModel = eligibleModels.find((m) => m.modelId === requestedModelId);
    }
    if (!chosenModel) {
      chosenModel = pickBestModelForStrategy(eligibleModels, {
        defaultModel: provider.defaultModel,
        routingStrategy: params.routingStrategy || 'cost_optimized',
        taskType: params.taskType,
        requireJson: params.requireJson,
      });
    }
    if (!chosenModel) return;

    // Ensure compatible keys exist for this tier
    const allowPaidKeys = chosenModel.tier === 'paid' && paidAllowed;
    const keys = filterHealthyKeys(provider.keys, allowPaidKeys || chosenModel.tier === 'free', now).filter(
      (k) => (chosenModel!.tier === 'paid' ? true : k.tier === 'free' || paidAllowed)
    );
    if (keys.length === 0) return;

    const dedupeKey = `${provider.providerKey}::${chosenModel.modelId}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);

    candidates.push({
      providerKey: provider.providerKey,
      adapterType: provider.adapterType,
      modelId: chosenModel.modelId,
      modelTier: chosenModel.tier,
      jsonMode: chosenModel.capabilities?.jsonMode ?? true,
      pricing: chosenModel.pricing,
      keyIds: keys.map((k) => k.keyId),
      reason,
    });
  };

  // 1. Explicit feature default first
  if (params.defaultProvider) {
    const p = providerMap.get(params.defaultProvider);
    if (p) tryAddCandidate(p, params.defaultModel, 'feature_default');
  }

  // 2. Configured fallback chain
  for (const fb of params.fallbackChain || []) {
    const p = providerMap.get(fb.providerKey);
    if (p) tryAddCandidate(p, fb.modelId, 'feature_fallback');
  }

  // 3. Remaining active providers sorted by routing strategy + priority
  if (params.routingStrategy !== 'explicit') {
    const ordered = [...params.providers].sort((a, b) => {
      if (params.routingStrategy === 'cost_optimized') {
        const aFree = a.tier === 'free' || a.models.some((m) => m.isEnabled && m.tier === 'free');
        const bFree = b.tier === 'free' || b.models.some((m) => m.isEnabled && m.tier === 'free');
        if (aFree !== bFree) return aFree ? -1 : 1;
      }
      return a.priority - b.priority;
    });

    for (const p of ordered) {
      tryAddCandidate(p, undefined, `auto_failover_${params.routingStrategy || 'cost_optimized'}`);
    }
  }

  return candidates;
}

function pickBestModelForStrategy(
  models: PolicyModelInfo[],
  opts: {
    defaultModel: string;
    routingStrategy: RoutingStrategy;
    taskType?: AiTaskType;
    requireJson?: boolean;
  }
): PolicyModelInfo | undefined {
  const scored = models.map((m) => {
    let score = 0;
    if (m.modelId === opts.defaultModel || m.isDefault) score += 20;
    if (opts.taskType && m.taskTypes.includes(opts.taskType)) score += 30;
    if (opts.requireJson && m.capabilities?.jsonMode) score += 25;
    if (opts.taskType === 'insights' && m.capabilities?.reasoning) score += 15;
    if (opts.routingStrategy === 'cost_optimized') {
      if (m.tier === 'free') score += 40;
      score -= (m.pricing.inputPer1MTokensUsd + m.pricing.outputPer1MTokensUsd) * 2;
    } else if (opts.routingStrategy === 'quality_first') {
      if (m.capabilities?.reasoning) score += 25;
    } else if (opts.routingStrategy === 'balanced') {
      if (m.tier === 'free') score += 20;
    }
    return { model: m, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.model;
}
