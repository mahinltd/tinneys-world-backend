import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  calculateEstimatedCostUsd,
  estimateTokenCount,
  filterHealthyKeys,
  interpolatePromptTemplate,
  maskApiKey,
  redactSensitiveData,
  selectEligibleRouteCandidates,
  type PolicyProviderInfo,
} from './aiPolicy';

describe('AI Policy, Redaction & Multi-Provider Routing', () => {
  it('redacts BD phone numbers, emails, secrets, addresses, and payment numbers', () => {
    const input = {
      customerName: 'Rahim',
      mobile: '+8801712345678',
      email: 'rahim@example.com',
      password: 'mySecretPassword',
      fullAddress: 'House 12, Road 5, Dhanmondi',
      note: 'My key is AIzaSyDemoSecretKey1234567890123 and card 4532111122223333',
    };

    const res = redactSensitiveData(input);
    assert.equal(res.sanitized.customerName, 'Rahim');
    assert.equal(res.sanitized.mobile, '[REDACTED_PHONE]');
    assert.equal(res.sanitized.email, '[REDACTED_EMAIL]');
    assert.equal(res.sanitized.password, '[REDACTED]');
    assert.equal(res.sanitized.fullAddress, '[REDACTED_ADDRESS]');
    assert.ok(!res.sanitized.note.includes('AIzaSyDemoSecretKey'));
    assert.ok(!res.sanitized.note.includes('4532111122223333'));
    assert.ok(res.redactedCount >= 6);
  });

  it('masks API keys safely and calculates cost accurately', () => {
    assert.equal(maskApiKey('gsk_1234567890abcdef'), 'gsk••••cdef');
    assert.equal(maskApiKey('short'), '••••');
    assert.equal(estimateTokenCount('hello world!!'), 4);
    assert.equal(
      calculateEstimatedCostUsd(1000, 500, { inputPer1MTokensUsd: 0.5, outputPer1MTokensUsd: 1.5 }, 'free'),
      0
    );
    assert.equal(
      calculateEstimatedCostUsd(100_000, 100_000, { inputPer1MTokensUsd: 1, outputPer1MTokensUsd: 2 }, 'paid'),
      0.3
    );
    assert.equal(interpolatePromptTemplate('Query: {{q}} in {{lang}}', { q: 'shoes', lang: 'bn' }), 'Query: shoes in bn');
  });

  it('never routes to paid models when free tier is exhausted and paid fallback is disallowed', () => {
    const providers: PolicyProviderInfo[] = [
      {
        providerKey: 'gemini',
        adapterType: 'gemini',
        isEnabled: true,
        emergencyDisabled: false,
        priority: 1,
        tier: 'mixed',
        allowPaidFallback: false,
        dailyRequestLimit: 10,
        monthlyRequestLimit: 100,
        monthlySpendingLimitUsd: 50,
        defaultModel: 'gemini-4-hydrogen',
        keys: [
          { keyId: 'k1', tier: 'free', isEnabled: true, isDefault: true, healthStatus: 'healthy' },
          { keyId: 'k2', tier: 'paid', isEnabled: true, isDefault: false, healthStatus: 'healthy' },
        ],
        models: [
          {
            modelId: 'gemini-4-hydrogen',
            isEnabled: true,
            isDefault: true,
            tier: 'free',
            taskTypes: ['search'],
            capabilities: { jsonMode: true, systemPrompt: true, streaming: true, reasoning: true },
            pricing: { inputPer1MTokensUsd: 0, outputPer1MTokensUsd: 0 },
          },
          {
            modelId: 'gemini-4-neon',
            isEnabled: true,
            isDefault: false,
            tier: 'paid',
            taskTypes: ['search'],
            capabilities: { jsonMode: true, systemPrompt: true, streaming: true, reasoning: true },
            pricing: { inputPer1MTokensUsd: 2, outputPer1MTokensUsd: 8 },
          },
        ],
      },
      {
        providerKey: 'groq',
        adapterType: 'openai_compatible',
        isEnabled: true,
        emergencyDisabled: false,
        priority: 2,
        tier: 'free',
        allowPaidFallback: false,
        dailyRequestLimit: 100,
        monthlyRequestLimit: 1000,
        monthlySpendingLimitUsd: 0,
        defaultModel: 'llama-3.3-70b-versatile',
        keys: [{ keyId: 'g1', tier: 'free', isEnabled: true, isDefault: true, healthStatus: 'healthy' }],
        models: [
          {
            modelId: 'llama-3.3-70b-versatile',
            isEnabled: true,
            isDefault: true,
            tier: 'free',
            taskTypes: ['search'],
            capabilities: { jsonMode: true, systemPrompt: true, streaming: true, reasoning: false },
            pricing: { inputPer1MTokensUsd: 0, outputPer1MTokensUsd: 0 },
          },
        ],
      },
    ];

    const candidates = selectEligibleRouteCandidates({
      providers,
      usageByProvider: {
        gemini: { dailyRequests: 10, monthlyRequests: 10, monthlySpendUsd: 0 },
        groq: { dailyRequests: 2, monthlyRequests: 2, monthlySpendUsd: 0 },
      },
      defaultProvider: 'gemini',
      defaultModel: 'gemini-4-hydrogen',
      routingStrategy: 'cost_optimized',
      taskType: 'search',
      requireJson: true,
      featureAllowPaidTier: false,
    });

    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].providerKey, 'groq');
    assert.equal(candidates[0].modelTier, 'free');
  });

  it('rotates away from invalid or cooling-down rate-limited keys', () => {
    const now = new Date('2026-12-11T10:00:00Z');
    const keys = filterHealthyKeys(
      [
        { keyId: 'bad', tier: 'free', isEnabled: true, isDefault: true, healthStatus: 'invalid' },
        {
          keyId: 'cooling',
          tier: 'free',
          isEnabled: true,
          isDefault: false,
          healthStatus: 'rate_limited',
          cooldownUntil: '2026-12-11T10:05:00Z',
        },
        { keyId: 'ok', tier: 'free', isEnabled: true, isDefault: false, healthStatus: 'healthy' },
      ],
      false,
      now
    );
    assert.deepEqual(
      keys.map((k) => k.keyId),
      ['ok']
    );
  });
});
