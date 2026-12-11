import mongoose, { Schema, type Document } from 'mongoose';

export type AiHealthStatus =
  | 'connected'
  | 'disconnected'
  | 'rate_limited'
  | 'invalid_api_key'
  | 'provider_error'
  | 'temporarily_unavailable';

export interface IAiProviderKey {
  keyId: string;
  label: string;
  encryptedKey: string;
  maskedKey: string;
  source: 'database' | 'env';
  tier: 'free' | 'paid';
  isEnabled: boolean;
  isDefault: boolean;
  healthStatus: 'healthy' | 'rate_limited' | 'invalid' | 'expired' | 'error';
  totalRequests: number;
  failedRequests: number;
  cooldownUntil?: Date;
  lastUsedAt?: Date;
  lastError?: string;
  errorHistory: Array<{ message: string; statusCode?: number; at: Date }>;
}

export interface IAiModelDef {
  modelId: string;
  displayName: string;
  isEnabled: boolean;
  isDefault: boolean;
  taskTypes: string[];
  capabilities: {
    jsonMode: boolean;
    systemPrompt: boolean;
    streaming: boolean;
    reasoning: boolean;
  };
  tier: 'free' | 'paid';
  contextLimit: number;
  maxInputTokens: number;
  maxOutputTokens: number;
  pricing: {
    inputPer1MTokensUsd: number;
    outputPer1MTokensUsd: number;
    currency: string;
  };
  lastTestedAt?: Date;
  lastTestSuccess?: boolean;
  lastTestMessage?: string;
}

export interface IAiProviderConfig extends Document {
  providerKey: string;
  adapterType: 'gemini' | 'openai_compatible' | 'cloudflare_workers_ai' | 'cohere' | string;
  displayName: string;
  isEnabled: boolean;
  emergencyDisabled: boolean;
  priority: number;
  baseUrl: string;
  tier: 'free' | 'paid' | 'mixed';
  allowPaidFallback: boolean;
  dailyRequestLimit: number;
  monthlyRequestLimit: number;
  monthlySpendingLimitUsd: number;
  defaultModel: string;
  dataRetentionPolicy: {
    zeroDataRetention: boolean;
    privacyCompliant: boolean;
    policyUrl?: string;
    notes?: string;
  };
  rateLimitInfo: {
    requestsPerMinute?: number;
    tokensPerMinute?: number;
    remainingRequests?: number;
    remainingTokens?: number;
    resetAt?: Date;
  };
  health: {
    status: AiHealthStatus;
    lastCheckedAt?: Date;
    lastSuccessAt?: Date;
    lastErrorAt?: Date;
    lastError?: string;
    latencyMs?: number;
  };
  errorLog: Array<{
    message: string;
    code?: string;
    statusCode?: number;
    keyLabel?: string;
    timestamp: Date;
  }>;
  extraConfig: {
    accountId?: string;
    headers?: Record<string, string>;
  };
  keys: IAiProviderKey[];
  models: IAiModelDef[];
  createdAt: Date;
  updatedAt: Date;
}

const AiProviderConfigSchema = new Schema<IAiProviderConfig>(
  {
    providerKey: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    adapterType: { type: String, required: true, default: 'openai_compatible' },
    displayName: { type: String, required: true, trim: true },
    isEnabled: { type: Boolean, default: true, index: true },
    emergencyDisabled: { type: Boolean, default: false },
    priority: { type: Number, default: 10 },
    baseUrl: { type: String, required: true, trim: true },
    tier: { type: String, enum: ['free', 'paid', 'mixed'], default: 'free' },
    allowPaidFallback: { type: Boolean, default: false },
    dailyRequestLimit: { type: Number, default: 0, min: 0 },
    monthlyRequestLimit: { type: Number, default: 0, min: 0 },
    monthlySpendingLimitUsd: { type: Number, default: 0, min: 0 },
    defaultModel: { type: String, required: true, trim: true },
    dataRetentionPolicy: {
      zeroDataRetention: { type: Boolean, default: false },
      privacyCompliant: { type: Boolean, default: true },
      policyUrl: String,
      notes: String,
    },
    rateLimitInfo: {
      requestsPerMinute: Number,
      tokensPerMinute: Number,
      remainingRequests: Number,
      remainingTokens: Number,
      resetAt: Date,
    },
    health: {
      status: {
        type: String,
        enum: [
          'connected',
          'disconnected',
          'rate_limited',
          'invalid_api_key',
          'provider_error',
          'temporarily_unavailable',
        ],
        default: 'disconnected',
      },
      lastCheckedAt: Date,
      lastSuccessAt: Date,
      lastErrorAt: Date,
      lastError: String,
      latencyMs: Number,
    },
    errorLog: [
      {
        message: { type: String, required: true },
        code: String,
        statusCode: Number,
        keyLabel: String,
        timestamp: { type: Date, default: Date.now },
      },
    ],
    extraConfig: {
      accountId: String,
      headers: { type: Schema.Types.Mixed },
    },
    keys: [
      {
        keyId: { type: String, required: true },
        label: { type: String, required: true },
        encryptedKey: { type: String, required: true },
        maskedKey: { type: String, required: true },
        source: { type: String, enum: ['database', 'env'], default: 'database' },
        tier: { type: String, enum: ['free', 'paid'], default: 'free' },
        isEnabled: { type: Boolean, default: true },
        isDefault: { type: Boolean, default: false },
        healthStatus: {
          type: String,
          enum: ['healthy', 'rate_limited', 'invalid', 'expired', 'error'],
          default: 'healthy',
        },
        totalRequests: { type: Number, default: 0 },
        failedRequests: { type: Number, default: 0 },
        cooldownUntil: Date,
        lastUsedAt: Date,
        lastError: String,
        errorHistory: [
          {
            message: String,
            statusCode: Number,
            at: { type: Date, default: Date.now },
          },
        ],
      },
    ],
    models: [
      {
        modelId: { type: String, required: true },
        displayName: { type: String, required: true },
        isEnabled: { type: Boolean, default: true },
        isDefault: { type: Boolean, default: false },
        taskTypes: { type: [String], default: ['chat'] },
        capabilities: {
          jsonMode: { type: Boolean, default: true },
          systemPrompt: { type: Boolean, default: true },
          streaming: { type: Boolean, default: false },
          reasoning: { type: Boolean, default: false },
        },
        tier: { type: String, enum: ['free', 'paid'], default: 'free' },
        contextLimit: { type: Number, default: 32768 },
        maxInputTokens: { type: Number, default: 16384 },
        maxOutputTokens: { type: Number, default: 2048 },
        pricing: {
          inputPer1MTokensUsd: { type: Number, default: 0 },
          outputPer1MTokensUsd: { type: Number, default: 0 },
          currency: { type: String, default: 'USD' },
        },
        lastTestedAt: Date,
        lastTestSuccess: Boolean,
        lastTestMessage: String,
      },
    ],
  },
  { timestamps: true }
);

export const AiProviderConfig = mongoose.model<IAiProviderConfig>(
  'AiProviderConfig',
  AiProviderConfigSchema
);

// Sections 210 & 211: AI Feature Routing & Prompt Versioning
export interface IAiFeatureMapping extends Document {
  featureKey:
    | 'product_search'
    | 'product_recommendation'
    | 'customer_support'
    | 'description_generator'
    | 'review_sentiment'
    | 'business_insights'
    | 'category_search_assistant';
  displayName: { bn: string; en: string };
  isEnabled: boolean;
  routingStrategy: 'cost_optimized' | 'balanced' | 'quality_first' | 'explicit';
  defaultProvider: string;
  defaultModel: string;
  fallbackChain: Array<{ providerKey: string; modelId: string }>;
  requireJson: boolean;
  allowPaidTier: boolean;
  cacheTtlSeconds: number;
  privacyMaskPii: boolean;
  activePromptVersion: number;
  systemPrompt: string;
  userPromptTemplate: string;
  responseFormat: 'json' | 'text';
  modelParameters: {
    temperature?: number;
    maxOutputTokens?: number;
    topP?: number;
  };
  promptHistory: Array<{
    version: number;
    systemPrompt: string;
    userPromptTemplate: string;
    responseFormat: 'json' | 'text';
    modelParameters?: Record<string, unknown>;
    note?: string;
    updatedBy?: mongoose.Types.ObjectId;
    updatedAt: Date;
  }>;
  createdAt: Date;
  updatedAt: Date;
}

const AiFeatureMappingSchema = new Schema<IAiFeatureMapping>(
  {
    featureKey: {
      type: String,
      required: true,
      unique: true,
      enum: [
        'product_search',
        'product_recommendation',
        'customer_support',
        'description_generator',
        'review_sentiment',
        'business_insights',
        'category_search_assistant',
      ],
      index: true,
    },
    displayName: {
      bn: { type: String, required: true },
      en: { type: String, required: true },
    },
    isEnabled: { type: Boolean, default: true },
    routingStrategy: {
      type: String,
      enum: ['cost_optimized', 'balanced', 'quality_first', 'explicit'],
      default: 'cost_optimized',
    },
    defaultProvider: { type: String, default: 'gemini' },
    defaultModel: { type: String, default: 'gemini-4-hydrogen' },
    fallbackChain: [
      {
        providerKey: { type: String, required: true },
        modelId: { type: String, required: true },
      },
    ],
    requireJson: { type: Boolean, default: true },
    allowPaidTier: { type: Boolean, default: false },
    cacheTtlSeconds: { type: Number, default: 300, min: 0 },
    privacyMaskPii: { type: Boolean, default: true },
    activePromptVersion: { type: Number, default: 1 },
    systemPrompt: { type: String, required: true },
    userPromptTemplate: { type: String, required: true },
    responseFormat: { type: String, enum: ['json', 'text'], default: 'json' },
    modelParameters: {
      temperature: { type: Number, default: 0.2 },
      maxOutputTokens: { type: Number, default: 1024 },
      topP: Number,
    },
    promptHistory: [
      {
        version: { type: Number, required: true },
        systemPrompt: { type: String, required: true },
        userPromptTemplate: { type: String, required: true },
        responseFormat: { type: String, enum: ['json', 'text'], default: 'json' },
        modelParameters: { type: Schema.Types.Mixed },
        note: String,
        updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
        updatedAt: { type: Date, default: Date.now },
      },
    ],
  },
  { timestamps: true }
);

export const AiFeatureMapping = mongoose.model<IAiFeatureMapping>(
  'AiFeatureMapping',
  AiFeatureMappingSchema
);

// Sections 207 & 214: AI Usage, Token & Cost Telemetry
export interface IAiUsageLog extends Document {
  requestId: string;
  featureKey: string;
  providerKey: string;
  modelId: string;
  keyId?: string;
  tier: 'free' | 'paid';
  success: boolean;
  isFallback: boolean;
  fallbackFromProvider?: string;
  cacheHit: boolean;
  inputTokens: number;
  outputTokens: number;
  isEstimatedUsage: boolean;
  estimatedCostUsd: number;
  latencyMs: number;
  errorCode?: string;
  errorMessage?: string;
  dateKey: string;
  monthKey: string;
  expiresAt: Date;
  createdAt: Date;
}

const AiUsageLogSchema = new Schema<IAiUsageLog>(
  {
    requestId: { type: String, required: true, index: true },
    featureKey: { type: String, required: true, index: true },
    providerKey: { type: String, required: true, index: true },
    modelId: { type: String, required: true },
    keyId: String,
    tier: { type: String, enum: ['free', 'paid'], default: 'free' },
    success: { type: Boolean, required: true, index: true },
    isFallback: { type: Boolean, default: false, index: true },
    fallbackFromProvider: String,
    cacheHit: { type: Boolean, default: false },
    inputTokens: { type: Number, default: 0 },
    outputTokens: { type: Number, default: 0 },
    isEstimatedUsage: { type: Boolean, default: false },
    estimatedCostUsd: { type: Number, default: 0 },
    latencyMs: { type: Number, default: 0 },
    errorCode: String,
    errorMessage: String,
    dateKey: { type: String, required: true, index: true },
    monthKey: { type: String, required: true, index: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
AiUsageLogSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const AiUsageLog = mongoose.model<IAiUsageLog>('AiUsageLog', AiUsageLogSchema);

// Section 212: Background AI Task Queue with bounded retries
export interface IAiTaskQueue extends Document {
  jobType: 'description_generator' | 'review_sentiment' | 'business_insights' | 'custom_task';
  featureKey: string;
  status: 'queued' | 'processing' | 'completed' | 'failed' | 'dead_letter';
  payload: Record<string, unknown>;
  result?: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
  nextRetryAt?: Date;
  lastError?: string;
  providerUsed?: string;
  modelUsed?: string;
  createdBy?: mongoose.Types.ObjectId;
  completedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const AiTaskQueueSchema = new Schema<IAiTaskQueue>(
  {
    jobType: {
      type: String,
      enum: ['description_generator', 'review_sentiment', 'business_insights', 'custom_task'],
      required: true,
    },
    featureKey: { type: String, required: true, index: true },
    status: {
      type: String,
      enum: ['queued', 'processing', 'completed', 'failed', 'dead_letter'],
      default: 'queued',
      index: true,
    },
    payload: { type: Schema.Types.Mixed, required: true },
    result: { type: Schema.Types.Mixed },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 3, min: 1, max: 5 },
    nextRetryAt: Date,
    lastError: String,
    providerUsed: String,
    modelUsed: String,
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    completedAt: Date,
  },
  { timestamps: true }
);

export const AiTaskQueue = mongoose.model<IAiTaskQueue>('AiTaskQueue', AiTaskQueueSchema);
