import { env } from '../../config/env';
import {
  AiFeatureMapping,
  AiProviderConfig,
  type IAiFeatureMapping,
  type IAiProviderConfig,
} from '../../models/AiSystem';
import { maskApiKey } from '../../utils/aiPolicy';
import { encryptSecret } from '../../utils/security';

export const DEFAULT_AI_PROVIDERS = [
  {
    providerKey: 'gemini',
    adapterType: 'gemini',
    displayName: 'Google Gemini API',
    priority: 1,
    baseUrl: 'https://generativelanguage.googleapis.com',
    tier: 'mixed' as const,
    allowPaidFallback: false,
    dailyRequestLimit: 1000,
    monthlyRequestLimit: 25000,
    monthlySpendingLimitUsd: 0,
    defaultModel: 'gemini-4-hydrogen',
    dataRetentionPolicy: {
      zeroDataRetention: false,
      privacyCompliant: true,
      policyUrl: 'https://ai.google.dev/gemini-api/terms',
      notes: 'PII scrubbed by Tinney’s World privacy filter before dispatch.',
    },
    models: [
      {
        modelId: 'gemini-4-hydrogen',
        displayName: 'Gemini 4 Hydrogen (Fast & Capable)',
        isEnabled: true,
        isDefault: true,
        taskTypes: ['search', 'recommendation', 'support', 'description', 'sentiment', 'category_assistant', 'json', 'chat'],
        capabilities: { jsonMode: true, systemPrompt: true, streaming: true, reasoning: true },
        tier: 'free' as const,
        contextLimit: 1048576,
        maxInputTokens: 128000,
        maxOutputTokens: 8192,
        pricing: { inputPer1MTokensUsd: 0, outputPer1MTokensUsd: 0, currency: 'USD' },
      },
      {
        modelId: 'gemini-3.5-flash-lite',
        displayName: 'Gemini 3.5 Flash Lite',
        isEnabled: true,
        isDefault: false,
        taskTypes: ['search', 'category_assistant', 'sentiment', 'json'],
        capabilities: { jsonMode: true, systemPrompt: true, streaming: true, reasoning: false },
        tier: 'free' as const,
        contextLimit: 1048576,
        maxInputTokens: 64000,
        maxOutputTokens: 4096,
        pricing: { inputPer1MTokensUsd: 0, outputPer1MTokensUsd: 0, currency: 'USD' },
      },
      {
        modelId: 'gemini-4-neon',
        displayName: 'Gemini 4 Neon (Advanced Reasoning)',
        isEnabled: false,
        isDefault: false,
        taskTypes: ['insights', 'reasoning', 'recommendation', 'json'],
        capabilities: { jsonMode: true, systemPrompt: true, streaming: true, reasoning: true },
        tier: 'paid' as const,
        contextLimit: 1048576,
        maxInputTokens: 256000,
        maxOutputTokens: 16384,
        pricing: { inputPer1MTokensUsd: 1.25, outputPer1MTokensUsd: 5.0, currency: 'USD' },
      },
    ],
  },
  {
    providerKey: 'groq',
    adapterType: 'openai_compatible',
    displayName: 'Groq LPU Inference API',
    priority: 2,
    baseUrl: 'https://api.groq.com/openai/v1',
    tier: 'free' as const,
    allowPaidFallback: false,
    dailyRequestLimit: 1000,
    monthlyRequestLimit: 25000,
    monthlySpendingLimitUsd: 0,
    defaultModel: 'llama-3.3-70b-versatile',
    dataRetentionPolicy: {
      zeroDataRetention: true,
      privacyCompliant: true,
      policyUrl: 'https://groq.com/privacy-policy/',
      notes: 'Fast LPU inference with zero prompt persistence on default free/API tier.',
    },
    models: [
      {
        modelId: 'llama-3.3-70b-versatile',
        displayName: 'Llama 3.3 70B Versatile',
        isEnabled: true,
        isDefault: true,
        taskTypes: ['recommendation', 'support', 'description', 'insights', 'json', 'chat'],
        capabilities: { jsonMode: true, systemPrompt: true, streaming: true, reasoning: true },
        tier: 'free' as const,
        contextLimit: 131072,
        maxInputTokens: 32768,
        maxOutputTokens: 4096,
        pricing: { inputPer1MTokensUsd: 0, outputPer1MTokensUsd: 0, currency: 'USD' },
      },
      {
        modelId: 'llama-3.1-8b-instant',
        displayName: 'Llama 3.1 8B Instant',
        isEnabled: true,
        isDefault: false,
        taskTypes: ['search', 'category_assistant', 'sentiment', 'json'],
        capabilities: { jsonMode: true, systemPrompt: true, streaming: true, reasoning: false },
        tier: 'free' as const,
        contextLimit: 131072,
        maxInputTokens: 16384,
        maxOutputTokens: 2048,
        pricing: { inputPer1MTokensUsd: 0, outputPer1MTokensUsd: 0, currency: 'USD' },
      },
    ],
  },
  {
    providerKey: 'openrouter',
    adapterType: 'openai_compatible',
    displayName: 'OpenRouter Unified API',
    priority: 3,
    baseUrl: 'https://openrouter.ai/api/v1',
    tier: 'mixed' as const,
    allowPaidFallback: false,
    dailyRequestLimit: 200,
    monthlyRequestLimit: 5000,
    monthlySpendingLimitUsd: 0,
    defaultModel: 'meta-llama/llama-3.3-70b-instruct:free',
    dataRetentionPolicy: {
      zeroDataRetention: false,
      privacyCompliant: true,
      policyUrl: 'https://openrouter.ai/privacy',
      notes: 'Router supports :free models and ZDR routing policies.',
    },
    models: [
      {
        modelId: 'meta-llama/llama-3.3-70b-instruct:free',
        displayName: 'Llama 3.3 70B Instruct (Free)',
        isEnabled: true,
        isDefault: true,
        taskTypes: ['search', 'recommendation', 'support', 'description', 'sentiment', 'json'],
        capabilities: { jsonMode: true, systemPrompt: true, streaming: true, reasoning: false },
        tier: 'free' as const,
        contextLimit: 131072,
        maxInputTokens: 32768,
        maxOutputTokens: 4096,
        pricing: { inputPer1MTokensUsd: 0, outputPer1MTokensUsd: 0, currency: 'USD' },
      },
      {
        modelId: 'google/gemma-3-27b-it:free',
        displayName: 'Gemma 3 27B IT (Free)',
        isEnabled: true,
        isDefault: false,
        taskTypes: ['search', 'category_assistant', 'support', 'chat'],
        capabilities: { jsonMode: false, systemPrompt: true, streaming: true, reasoning: false },
        tier: 'free' as const,
        contextLimit: 96000,
        maxInputTokens: 32768,
        maxOutputTokens: 2048,
        pricing: { inputPer1MTokensUsd: 0, outputPer1MTokensUsd: 0, currency: 'USD' },
      },
    ],
  },
  {
    providerKey: 'cloudflare',
    adapterType: 'cloudflare_workers_ai',
    displayName: 'Cloudflare Workers AI',
    priority: 4,
    baseUrl: 'https://api.cloudflare.com/client/v4',
    tier: 'free' as const,
    allowPaidFallback: false,
    dailyRequestLimit: 500,
    monthlyRequestLimit: 10000,
    monthlySpendingLimitUsd: 0,
    defaultModel: '@cf/meta/llama-3.1-8b-instruct',
    dataRetentionPolicy: {
      zeroDataRetention: true,
      privacyCompliant: true,
      policyUrl: 'https://www.cloudflare.com/privacypolicy/',
      notes: 'Edge inference within Cloudflare Workers AI.',
    },
    extraConfig: {
      accountId: env.ai.cloudflareAccountId || '',
    },
    models: [
      {
        modelId: '@cf/meta/llama-3.1-8b-instruct',
        displayName: 'Llama 3.1 8B Instruct (Workers AI)',
        isEnabled: true,
        isDefault: true,
        taskTypes: ['search', 'category_assistant', 'sentiment', 'support', 'chat'],
        capabilities: { jsonMode: false, systemPrompt: true, streaming: false, reasoning: false },
        tier: 'free' as const,
        contextLimit: 32768,
        maxInputTokens: 16384,
        maxOutputTokens: 1024,
        pricing: { inputPer1MTokensUsd: 0, outputPer1MTokensUsd: 0, currency: 'USD' },
      },
    ],
  },
  {
    providerKey: 'cohere',
    adapterType: 'cohere',
    displayName: 'Cohere Command API',
    priority: 5,
    baseUrl: 'https://api.cohere.com/v2',
    tier: 'free' as const,
    allowPaidFallback: false,
    dailyRequestLimit: 300,
    monthlyRequestLimit: 1000,
    monthlySpendingLimitUsd: 0,
    defaultModel: 'command-a-03-2025',
    dataRetentionPolicy: {
      zeroDataRetention: false,
      privacyCompliant: true,
      policyUrl: 'https://cohere.com/privacy',
      notes: 'Trial keys rate-limited; production paid keys have configurable retention.',
    },
    models: [
      {
        modelId: 'command-a-03-2025',
        displayName: 'Cohere Command A',
        isEnabled: true,
        isDefault: true,
        taskTypes: ['support', 'description', 'recommendation', 'insights', 'json'],
        capabilities: { jsonMode: true, systemPrompt: true, streaming: true, reasoning: true },
        tier: 'free' as const,
        contextLimit: 256000,
        maxInputTokens: 64000,
        maxOutputTokens: 4096,
        pricing: { inputPer1MTokensUsd: 0, outputPer1MTokensUsd: 0, currency: 'USD' },
      },
    ],
  },
  {
    providerKey: 'sambanova',
    adapterType: 'openai_compatible',
    displayName: 'SambaNova Cloud API',
    priority: 6,
    baseUrl: 'https://api.sambanova.ai/v1',
    tier: 'free' as const,
    allowPaidFallback: false,
    dailyRequestLimit: 500,
    monthlyRequestLimit: 10000,
    monthlySpendingLimitUsd: 0,
    defaultModel: 'Meta-Llama-3.3-70B-Instruct',
    dataRetentionPolicy: {
      zeroDataRetention: true,
      privacyCompliant: true,
      policyUrl: 'https://sambanova.ai/privacy-policy',
      notes: 'High-throughput OpenAI-compatible RDU cloud inference.',
    },
    models: [
      {
        modelId: 'Meta-Llama-3.3-70B-Instruct',
        displayName: 'Meta Llama 3.3 70B Instruct',
        isEnabled: true,
        isDefault: true,
        taskTypes: ['recommendation', 'support', 'description', 'insights', 'json'],
        capabilities: { jsonMode: true, systemPrompt: true, streaming: true, reasoning: true },
        tier: 'free' as const,
        contextLimit: 131072,
        maxInputTokens: 32768,
        maxOutputTokens: 4096,
        pricing: { inputPer1MTokensUsd: 0, outputPer1MTokensUsd: 0, currency: 'USD' },
      },
    ],
  },
  {
    providerKey: 'nvidia_nim',
    adapterType: 'openai_compatible',
    displayName: 'NVIDIA NIM API',
    priority: 7,
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    tier: 'free' as const,
    allowPaidFallback: false,
    dailyRequestLimit: 500,
    monthlyRequestLimit: 10000,
    monthlySpendingLimitUsd: 0,
    defaultModel: 'meta/llama-3.3-70b-instruct',
    dataRetentionPolicy: {
      zeroDataRetention: true,
      privacyCompliant: true,
      policyUrl: 'https://www.nvidia.com/en-us/about-nvidia/privacy-policy/',
      notes: 'NVIDIA hosted NIM microservices via OpenAI-compatible interface.',
    },
    models: [
      {
        modelId: 'meta/llama-3.3-70b-instruct',
        displayName: 'NVIDIA NIM Llama 3.3 70B Instruct',
        isEnabled: true,
        isDefault: true,
        taskTypes: ['search', 'recommendation', 'support', 'description', 'insights', 'json'],
        capabilities: { jsonMode: true, systemPrompt: true, streaming: true, reasoning: true },
        tier: 'free' as const,
        contextLimit: 131072,
        maxInputTokens: 32768,
        maxOutputTokens: 4096,
        pricing: { inputPer1MTokensUsd: 0, outputPer1MTokensUsd: 0, currency: 'USD' },
      },
    ],
  },
];

export const DEFAULT_AI_FEATURES: Array<{
  featureKey: IAiFeatureMapping['featureKey'];
  displayName: { bn: string; en: string };
  routingStrategy: IAiFeatureMapping['routingStrategy'];
  defaultProvider: string;
  defaultModel: string;
  fallbackChain: Array<{ providerKey: string; modelId: string }>;
  requireJson: boolean;
  responseFormat: 'json' | 'text';
  cacheTtlSeconds: number;
  systemPrompt: string;
  userPromptTemplate: string;
}> = [
  {
    featureKey: 'product_search',
    displayName: { bn: 'AI প্রোডাক্ট সার্চ', en: 'AI Product Search' },
    routingStrategy: 'cost_optimized',
    defaultProvider: 'gemini',
    defaultModel: 'gemini-4-hydrogen',
    fallbackChain: [
      { providerKey: 'groq', modelId: 'llama-3.1-8b-instant' },
      { providerKey: 'openrouter', modelId: 'meta-llama/llama-3.3-70b-instruct:free' },
      { providerKey: 'sambanova', modelId: 'Meta-Llama-3.3-70B-Instruct' },
    ],
    requireJson: true,
    responseFormat: 'json',
    cacheTtlSeconds: 300,
    systemPrompt:
      'You convert Bangla, Banglish, or English shopping queries into clean JSON search filters with keys: keywords (array of strings), minPrice (number?), maxPrice (number?), categoryHint (string?), brandHint (string?), sort (price_asc|price_desc|newest|best_selling|highest_rated|relevant), inStockOnly (boolean?). Return valid JSON only.',
    userPromptTemplate:
      'Extract structured e-commerce search filters for this customer query from Bangladesh: "{{query}}"',
  },
  {
    featureKey: 'product_recommendation',
    displayName: { bn: 'AI প্রোডাক্ট রিকমেন্ডেশন', en: 'AI Product Recommendation' },
    routingStrategy: 'cost_optimized',
    defaultProvider: 'gemini',
    defaultModel: 'gemini-4-hydrogen',
    fallbackChain: [
      { providerKey: 'groq', modelId: 'llama-3.3-70b-versatile' },
      { providerKey: 'nvidia_nim', modelId: 'meta/llama-3.3-70b-instruct' },
    ],
    requireJson: true,
    responseFormat: 'json',
    cacheTtlSeconds: 180,
    systemPrompt:
      'Select up to {{limit}} best matching SKUs ONLY from the provided catalog JSON. Respond strictly with JSON object { "picks": [{ "sku": "string", "reason": "concise reason in {{langLabel}}" }] }.',
    userPromptTemplate:
      'Customer preference: "{{preferencePrompt}}" | Budget: {{budgetBdt}} BDT | Language: {{lang}}\nAvailable catalog items:\n{{catalogSummary}}',
  },
  {
    featureKey: 'customer_support',
    displayName: { bn: 'AI কাস্টমার সাপোর্ট', en: 'AI Customer Support' },
    routingStrategy: 'balanced',
    defaultProvider: 'gemini',
    defaultModel: 'gemini-4-hydrogen',
    fallbackChain: [
      { providerKey: 'groq', modelId: 'llama-3.3-70b-versatile' },
      { providerKey: 'cohere', modelId: 'command-a-03-2025' },
    ],
    requireJson: false,
    responseFormat: 'text',
    cacheTtlSeconds: 60,
    systemPrompt:
      "You are Tinney's World customer support assistant. Answer politely and accurately in {{langLabel}} based strictly on the provided store policies, FAQs, and verifiedOrder context. Never invent order statuses or refund promises.",
    userPromptTemplate: 'Store context:\n{{contextJson}}\n\nCustomer question: "{{question}}"',
  },
  {
    featureKey: 'description_generator',
    displayName: { bn: 'AI প্রোডাক্ট ডিসক্রিপশন জেনারেটর', en: 'AI Product Description Generator' },
    routingStrategy: 'quality_first',
    defaultProvider: 'gemini',
    defaultModel: 'gemini-4-hydrogen',
    fallbackChain: [
      { providerKey: 'groq', modelId: 'llama-3.3-70b-versatile' },
      { providerKey: 'sambanova', modelId: 'Meta-Llama-3.3-70B-Instruct' },
    ],
    requireJson: true,
    responseFormat: 'json',
    cacheTtlSeconds: 600,
    systemPrompt:
      'You are an e-commerce copywriter for Tinney’s World Bangladesh. Generate bilingual product copy strictly as valid JSON: { "descriptionBn": "...", "descriptionEn": "...", "highlightsBn": ["..."], "highlightsEn": ["..."], "seoTitle": "...", "seoDescription": "..." }.',
    userPromptTemplate:
      'Generate compelling, accurate product descriptions for:\nName: {{productName}}\nCategory: {{categoryName}}\nBrand: {{brandName}}\nKey Attributes/Specs: {{specsJson}}\nTone: {{tone}}',
  },
  {
    featureKey: 'review_sentiment',
    displayName: { bn: 'AI রিভিউ সেন্টিমেন্ট বিশ্লেষণ', en: 'AI Review Sentiment Analysis' },
    routingStrategy: 'cost_optimized',
    defaultProvider: 'gemini',
    defaultModel: 'gemini-4-hydrogen',
    fallbackChain: [
      { providerKey: 'groq', modelId: 'llama-3.1-8b-instant' },
      { providerKey: 'cohere', modelId: 'command-a-03-2025' },
    ],
    requireJson: true,
    responseFormat: 'json',
    cacheTtlSeconds: 600,
    systemPrompt:
      'Analyze customer reviews (Bangla/English) and return strict JSON: { "overallSentiment": "positive|mixed|negative", "sentimentScore": 0-100, "topPros": ["..."], "topCons": ["..."], "summaryBn": "...", "summaryEn": "...", "actionableAdvice": "..." }.',
    userPromptTemplate: 'Analyze these {{reviewCount}} customer reviews for product "{{productName}}":\n{{reviewsJson}}',
  },
  {
    featureKey: 'business_insights',
    displayName: { bn: 'AI বিজনেস ইনসাইটস', en: 'AI Business Insights' },
    routingStrategy: 'quality_first',
    defaultProvider: 'gemini',
    defaultModel: 'gemini-4-hydrogen',
    fallbackChain: [
      { providerKey: 'groq', modelId: 'llama-3.3-70b-versatile' },
      { providerKey: 'nvidia_nim', modelId: 'meta/llama-3.3-70b-instruct' },
    ],
    requireJson: true,
    responseFormat: 'json',
    cacheTtlSeconds: 300,
    systemPrompt:
      'You are a retail data analyst for an e-commerce store in Bangladesh. Analyze anonymized KPI metrics and return strict JSON: { "executiveSummaryBn": "...", "executiveSummaryEn": "...", "risks": ["..."], "opportunities": ["..."], "recommendedActions": ["..."] }.',
    userPromptTemplate: 'Analyze this anonymized {{periodDays}}-day store performance snapshot:\n{{metricsJson}}',
  },
  {
    featureKey: 'category_search_assistant',
    displayName: { bn: 'AI ক্যাটাগরি সার্চ অ্যাসিস্ট্যান্ট', en: 'AI Category Search Assistant' },
    routingStrategy: 'cost_optimized',
    defaultProvider: 'gemini',
    defaultModel: 'gemini-4-hydrogen',
    fallbackChain: [
      { providerKey: 'groq', modelId: 'llama-3.1-8b-instant' },
      { providerKey: 'cloudflare', modelId: '@cf/meta/llama-3.1-8b-instruct' },
    ],
    requireJson: true,
    responseFormat: 'json',
    cacheTtlSeconds: 600,
    systemPrompt:
      'Match customer shopping need to up to 3 most relevant categories ONLY from the provided category list. Return strict JSON: { "matchedSlugs": ["slug1"], "reasonBn": "...", "reasonEn": "..." }.',
    userPromptTemplate: 'Customer need: "{{query}}"\nAvailable categories:\n{{categoriesJson}}',
  },
];

function getEnvKeyForProvider(providerKey: string): string {
  switch (providerKey) {
    case 'gemini':
      return env.ai.geminiApiKey.trim();
    case 'groq':
      return env.ai.groqApiKey.trim();
    case 'openrouter':
      return env.ai.openrouterApiKey.trim();
    case 'cloudflare':
      return env.ai.cloudflareApiToken.trim();
    case 'cohere':
      return env.ai.cohereApiKey.trim();
    case 'sambanova':
      return env.ai.sambanovaApiKey.trim();
    case 'nvidia_nim':
      return env.ai.nvidiaNimApiKey.trim();
    default:
      return '';
  }
}

let bootstrapPromise: Promise<void> | null = null;

export async function ensureAiCatalogBootstrapped(): Promise<void> {
  if (bootstrapPromise) return bootstrapPromise;

  bootstrapPromise = (async () => {
    for (const def of DEFAULT_AI_PROVIDERS) {
      const envKey = getEnvKeyForProvider(def.providerKey);
      const existing = await AiProviderConfig.findOne({ providerKey: def.providerKey });

      if (!existing) {
        const keys = envKey
          ? [
              {
                keyId: `env_${def.providerKey}_default`,
                label: 'Environment Default Key',
                encryptedKey: encryptSecret(envKey),
                maskedKey: maskApiKey(envKey),
                source: 'env' as const,
                tier: 'free' as const,
                isEnabled: true,
                isDefault: true,
                healthStatus: 'healthy' as const,
                totalRequests: 0,
                failedRequests: 0,
                errorHistory: [],
              },
            ]
          : [];

        await AiProviderConfig.create({
          ...def,
          isEnabled: true,
          keys,
          health: {
            status: envKey ? 'connected' : 'disconnected',
          },
        });
      } else if (envKey) {
        // Keep env key synchronized without overwriting admin database keys
        const envKeyId = `env_${def.providerKey}_default`;
        const idx = existing.keys.findIndex((k) => k.keyId === envKeyId);
        const encrypted = encryptSecret(envKey);
        const masked = maskApiKey(envKey);
        if (idx === -1) {
          existing.keys.push({
            keyId: envKeyId,
            label: 'Environment Default Key',
            encryptedKey: encrypted,
            maskedKey: masked,
            source: 'env',
            tier: 'free',
            isEnabled: true,
            isDefault: existing.keys.length === 0,
            healthStatus: 'healthy',
            totalRequests: 0,
            failedRequests: 0,
            errorHistory: [],
          });
          await existing.save();
        } else if (existing.keys[idx].maskedKey !== masked) {
          existing.keys[idx].encryptedKey = encrypted;
          existing.keys[idx].maskedKey = masked;
          existing.keys[idx].healthStatus = 'healthy';
          await existing.save();
        }
      }
    }

    for (const feat of DEFAULT_AI_FEATURES) {
      await AiFeatureMapping.updateOne(
        { featureKey: feat.featureKey },
        {
          $setOnInsert: {
            ...feat,
            isEnabled: true,
            allowPaidTier: false,
            privacyMaskPii: true,
            activePromptVersion: 1,
            modelParameters: { temperature: 0.2, maxOutputTokens: 1024 },
            promptHistory: [
              {
                version: 1,
                systemPrompt: feat.systemPrompt,
                userPromptTemplate: feat.userPromptTemplate,
                responseFormat: feat.responseFormat,
                modelParameters: { temperature: 0.2, maxOutputTokens: 1024 },
                note: 'Initial default prompt',
                updatedAt: new Date(),
              },
            ],
          },
        },
        { upsert: true }
      );
    }
  })().finally(() => {
    bootstrapPromise = null;
  });

  return bootstrapPromise;
}

export function sanitizeProviderForResponse(provider: IAiProviderConfig | Record<string, any>) {
  const obj = typeof (provider as IAiProviderConfig).toObject === 'function'
    ? (provider as IAiProviderConfig).toObject()
    : { ...provider };

  return {
    ...obj,
    keys: Array.isArray(obj.keys)
      ? obj.keys.map((k: Record<string, unknown>) => {
          const { encryptedKey: _stripped, ...safeKey } = k;
          return safeKey;
        })
      : [],
  };
}
