import { GoogleGenAI, Type } from '@google/genai';
import { estimateTokenCount } from '../../utils/aiPolicy';
import { isSafeExternalUrl } from '../../utils/security';

export interface AiGenerateRequest {
  model: string;
  systemPrompt?: string;
  userPrompt: string;
  requireJson?: boolean;
  geminiSchema?: Record<string, unknown>;
  temperature?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
}

export interface AiGenerateResponse {
  text: string;
  inputTokens: number;
  outputTokens: number;
  isEstimatedUsage: boolean;
  rateLimitInfo?: {
    remainingRequests?: number;
    remainingTokens?: number;
    resetAt?: Date;
  };
  rawModel?: string;
}

export type AiHealthStatus =
  | 'connected'
  | 'disconnected'
  | 'rate_limited'
  | 'invalid_api_key'
  | 'provider_error'
  | 'temporarily_unavailable';

export class AiAdapterError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly errorType:
      | 'rate_limited'
      | 'invalid_api_key'
      | 'provider_error'
      | 'temporarily_unavailable'
      | 'unsafe_url',
    public readonly retryAfterSeconds?: number
  ) {
    super(message);
    this.name = 'AiAdapterError';
  }
}

export interface IAiProviderAdapter {
  readonly adapterType: string;
  testConnection(params: {
    apiKey: string;
    baseUrl: string;
    model: string;
    extraConfig?: Record<string, unknown>;
  }): Promise<{
    ok: boolean;
    status: AiHealthStatus;
    message: string;
    latencyMs: number;
  }>;
  generate(params: {
    apiKey: string;
    baseUrl: string;
    request: AiGenerateRequest;
    extraConfig?: Record<string, unknown>;
  }): Promise<AiGenerateResponse>;
}

function classifyHttpStatus(status: number): AiAdapterError['errorType'] {
  if (status === 401 || status === 403) return 'invalid_api_key';
  if (status === 429) return 'rate_limited';
  if (status >= 500 || status === 408) return 'temporarily_unavailable';
  return 'provider_error';
}

function toHealthStatus(errorType: AiAdapterError['errorType']): AiHealthStatus {
  return errorType === 'unsafe_url' ? 'provider_error' : errorType;
}

function parseRateLimitHeaders(headers: Headers): AiGenerateResponse['rateLimitInfo'] | undefined {
  const remReq = headers.get('x-ratelimit-remaining-requests') || headers.get('x-ratelimit-remaining');
  const remTok = headers.get('x-ratelimit-remaining-tokens');
  const retryAfter = headers.get('retry-after');
  if (!remReq && !remTok && !retryAfter) return undefined;

  const info: NonNullable<AiGenerateResponse['rateLimitInfo']> = {};
  if (remReq && Number.isFinite(Number(remReq))) info.remainingRequests = Number(remReq);
  if (remTok && Number.isFinite(Number(remTok))) info.remainingTokens = Number(remTok);
  if (retryAfter && Number.isFinite(Number(retryAfter))) {
    info.resetAt = new Date(Date.now() + Number(retryAfter) * 1000);
  }
  return info;
}

// 1. Google Gemini Adapter (@google/genai SDK)
class GeminiAdapter implements IAiProviderAdapter {
  readonly adapterType = 'gemini';

  async testConnection(params: { apiKey: string; baseUrl: string; model: string }) {
    const started = Date.now();
    if (!params.apiKey) {
      return { ok: false, status: 'invalid_api_key' as const, message: 'API key is missing', latencyMs: 0 };
    }
    try {
      const ai = new GoogleGenAI({
        apiKey: params.apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
      const resp = await ai.models.generateContent({
        model: params.model || 'gemini-4-hydrogen',
        contents: 'Reply with OK.',
      });
      return {
        ok: Boolean(resp.text !== undefined),
        status: 'connected' as const,
        message: 'Connected to Google Gemini API',
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      const msg = (err as Error).message || 'Gemini connection error';
      const status: AiHealthStatus = /401|403|API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)
        ? 'invalid_api_key'
        : /429|RESOURCE_EXHAUSTED/i.test(msg)
          ? 'rate_limited'
          : 'provider_error';
      return { ok: false, status, message: msg, latencyMs: Date.now() - started };
    }
  }

  async generate(params: { apiKey: string; baseUrl: string; request: AiGenerateRequest }) {
    const ai = new GoogleGenAI({
      apiKey: params.apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const { request } = params;
    const isGemini4 = request.model.startsWith('gemini-4-');
    const config: Record<string, unknown> = {};
    if (request.systemPrompt) config.systemInstruction = request.systemPrompt;
    if (request.requireJson) {
      config.responseMimeType = 'application/json';
      if (request.geminiSchema) config.responseSchema = request.geminiSchema;
    }
    if (!isGemini4) {
      if (request.temperature !== undefined) config.temperature = request.temperature;
      if (request.maxOutputTokens !== undefined) config.maxOutputTokens = request.maxOutputTokens;
    }

    try {
      const resp = await ai.models.generateContent({
        model: request.model,
        contents: request.userPrompt,
        config: Object.keys(config).length > 0 ? config : undefined,
      });

      const text = resp.text || '';
      const meta = (resp as unknown as {
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      }).usageMetadata;

      const hasExact =
        typeof meta?.promptTokenCount === 'number' && typeof meta?.candidatesTokenCount === 'number';

      return {
        text,
        inputTokens: hasExact
          ? meta!.promptTokenCount!
          : estimateTokenCount(`${request.systemPrompt || ''}\n${request.userPrompt}`),
        outputTokens: hasExact ? meta!.candidatesTokenCount! : estimateTokenCount(text),
        isEstimatedUsage: !hasExact,
        rawModel: request.model,
      };
    } catch (err) {
      const msg = (err as Error).message || 'Gemini upstream failure';
      if (/401|403|API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)) {
        throw new AiAdapterError(msg, 401, 'invalid_api_key');
      }
      if (/429|RESOURCE_EXHAUSTED/i.test(msg)) {
        throw new AiAdapterError(msg, 429, 'rate_limited', 60);
      }
      if (/500|502|503|504|UNAVAILABLE|DEADLINE/i.test(msg)) {
        throw new AiAdapterError(msg, 503, 'temporarily_unavailable');
      }
      throw new AiAdapterError(msg, 502, 'provider_error');
    }
  }
}

// 2. OpenAI-Compatible Adapter (Groq, OpenRouter, SambaNova, NVIDIA NIM, and future providers)
class OpenAiCompatibleAdapter implements IAiProviderAdapter {
  readonly adapterType = 'openai_compatible';

  async testConnection(params: {
    apiKey: string;
    baseUrl: string;
    model: string;
    extraConfig?: Record<string, unknown>;
  }) {
    const started = Date.now();
    if (!params.apiKey) {
      return { ok: false, status: 'invalid_api_key' as const, message: 'API key is missing', latencyMs: 0 };
    }
    if (!isSafeExternalUrl(params.baseUrl)) {
      return { ok: false, status: 'provider_error' as const, message: 'Unsafe or invalid baseUrl', latencyMs: 0 };
    }

    try {
      await this.generate({
        apiKey: params.apiKey,
        baseUrl: params.baseUrl,
        extraConfig: params.extraConfig,
        request: {
          model: params.model,
          userPrompt: 'Reply with OK.',
          maxOutputTokens: 8,
          timeoutMs: 10_000,
        },
      });
      return {
        ok: true,
        status: 'connected' as const,
        message: 'Connected successfully',
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      if (err instanceof AiAdapterError) {
        return { ok: false, status: toHealthStatus(err.errorType), message: err.message, latencyMs: Date.now() - started };
      }
      return {
        ok: false,
        status: 'provider_error' as const,
        message: (err as Error).message,
        latencyMs: Date.now() - started,
      };
    }
  }

  async generate(params: {
    apiKey: string;
    baseUrl: string;
    request: AiGenerateRequest;
    extraConfig?: Record<string, unknown>;
  }): Promise<AiGenerateResponse> {
    const cleanBase = params.baseUrl.replace(/\/+$/, '');
    if (!isSafeExternalUrl(cleanBase)) {
      throw new AiAdapterError('Provider baseUrl blocked by URL safety check', 400, 'unsafe_url');
    }

    const endpoint = cleanBase.endsWith('/chat/completions') ? cleanBase : `${cleanBase}/chat/completions`;
    const messages: Array<{ role: string; content: string }> = [];
    if (params.request.systemPrompt) {
      messages.push({ role: 'system', content: params.request.systemPrompt });
    }
    messages.push({ role: 'user', content: params.request.userPrompt });

    const body: Record<string, unknown> = {
      model: params.request.model,
      messages,
    };
    if (params.request.requireJson) {
      body.response_format = { type: 'json_object' };
    }
    if (params.request.temperature !== undefined) body.temperature = params.request.temperature;
    if (params.request.maxOutputTokens !== undefined) body.max_tokens = params.request.maxOutputTokens;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.apiKey}`,
    };
    const extraHeaders = params.extraConfig?.headers as Record<string, string> | undefined;
    if (extraHeaders && typeof extraHeaders === 'object') {
      for (const [k, v] of Object.entries(extraHeaders)) {
        if (typeof v === 'string' && !/^authorization$/i.test(k)) headers[k] = v;
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.request.timeoutMs || 25_000);

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const rateLimitInfo = parseRateLimitHeaders(res.headers);
      const data = (await res.json().catch(() => ({}))) as Record<string, any>;

      if (!res.ok) {
        const errMsg = data?.error?.message || data?.message || `HTTP ${res.status}`;
        const retrySec = Number(res.headers.get('retry-after') || 60);
        throw new AiAdapterError(errMsg, res.status, classifyHttpStatus(res.status), retrySec);
      }

      const content = data?.choices?.[0]?.message?.content;
      const text = typeof content === 'string' ? content : JSON.stringify(content || '');
      const promptTokens = data?.usage?.prompt_tokens;
      const completionTokens = data?.usage?.completion_tokens;
      const hasExact = typeof promptTokens === 'number' && typeof completionTokens === 'number';

      return {
        text,
        inputTokens: hasExact
          ? promptTokens
          : estimateTokenCount(`${params.request.systemPrompt || ''}\n${params.request.userPrompt}`),
        outputTokens: hasExact ? completionTokens : estimateTokenCount(text),
        isEstimatedUsage: !hasExact,
        rateLimitInfo,
        rawModel: data?.model || params.request.model,
      };
    } catch (err) {
      if (err instanceof AiAdapterError) throw err;
      throw new AiAdapterError((err as Error).message || 'Network failure', 503, 'temporarily_unavailable');
    } finally {
      clearTimeout(timer);
    }
  }
}

// 3. Cloudflare Workers AI Adapter
class CloudflareWorkersAiAdapter implements IAiProviderAdapter {
  readonly adapterType = 'cloudflare_workers_ai';

  private buildRunUrl(baseUrl: string, model: string, extraConfig?: Record<string, unknown>): string {
    const accountId = String(extraConfig?.accountId || '').trim();
    const cleanBase = baseUrl.replace(/\/+$/, '');
    if (cleanBase.includes('{accountId}') && accountId) {
      return `${cleanBase.replace('{accountId}', encodeURIComponent(accountId))}/ai/run/${model}`;
    }
    if (accountId && !cleanBase.includes(accountId)) {
      return `${cleanBase}/accounts/${encodeURIComponent(accountId)}/ai/run/${model}`;
    }
    return `${cleanBase}/ai/run/${model}`;
  }

  async testConnection(params: {
    apiKey: string;
    baseUrl: string;
    model: string;
    extraConfig?: Record<string, unknown>;
  }) {
    const started = Date.now();
    if (!params.apiKey || !params.extraConfig?.accountId) {
      return {
        ok: false,
        status: 'invalid_api_key' as const,
        message: 'Cloudflare accountId and API token are required',
        latencyMs: 0,
      };
    }
    try {
      await this.generate({
        apiKey: params.apiKey,
        baseUrl: params.baseUrl,
        extraConfig: params.extraConfig,
        request: { model: params.model, userPrompt: 'Reply OK', maxOutputTokens: 8, timeoutMs: 10_000 },
      });
      return {
        ok: true,
        status: 'connected' as const,
        message: 'Connected to Cloudflare Workers AI',
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      const msg = (err as Error).message;
      const status: AiHealthStatus = err instanceof AiAdapterError ? toHealthStatus(err.errorType) : 'provider_error';
      return { ok: false, status, message: msg, latencyMs: Date.now() - started };
    }
  }

  async generate(params: {
    apiKey: string;
    baseUrl: string;
    request: AiGenerateRequest;
    extraConfig?: Record<string, unknown>;
  }): Promise<AiGenerateResponse> {
    const targetUrl = this.buildRunUrl(params.baseUrl, params.request.model, params.extraConfig);
    if (!isSafeExternalUrl(targetUrl)) {
      throw new AiAdapterError('Unsafe Cloudflare AI endpoint URL', 400, 'unsafe_url');
    }

    const messages: Array<{ role: string; content: string }> = [];
    if (params.request.systemPrompt) {
      messages.push({ role: 'system', content: params.request.systemPrompt });
    }
    messages.push({ role: 'user', content: params.request.userPrompt });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.request.timeoutMs || 25_000);
    try {
      const res = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${params.apiKey}`,
        },
        body: JSON.stringify({
          messages,
          max_tokens: params.request.maxOutputTokens || 1024,
        }),
        signal: controller.signal,
      });

      const data = (await res.json().catch(() => ({}))) as Record<string, any>;
      if (!res.ok || data?.success === false) {
        const msg = data?.errors?.[0]?.message || `HTTP ${res.status}`;
        throw new AiAdapterError(msg, res.status, classifyHttpStatus(res.status), 60);
      }

      const text = String(data?.result?.response || '');
      const usage = data?.result?.usage;
      const hasExact = typeof usage?.prompt_tokens === 'number' && typeof usage?.completion_tokens === 'number';

      return {
        text,
        inputTokens: hasExact
          ? usage.prompt_tokens
          : estimateTokenCount(`${params.request.systemPrompt || ''}\n${params.request.userPrompt}`),
        outputTokens: hasExact ? usage.completion_tokens : estimateTokenCount(text),
        isEstimatedUsage: !hasExact,
        rawModel: params.request.model,
      };
    } catch (err) {
      if (err instanceof AiAdapterError) throw err;
      throw new AiAdapterError((err as Error).message || 'Cloudflare AI error', 503, 'temporarily_unavailable');
    } finally {
      clearTimeout(timer);
    }
  }
}

// 4. Cohere API v2 Adapter
class CohereAdapter implements IAiProviderAdapter {
  readonly adapterType = 'cohere';

  async testConnection(params: { apiKey: string; baseUrl: string; model: string }) {
    const started = Date.now();
    if (!params.apiKey) {
      return { ok: false, status: 'invalid_api_key' as const, message: 'Cohere API key required', latencyMs: 0 };
    }
    try {
      await this.generate({
        apiKey: params.apiKey,
        baseUrl: params.baseUrl,
        request: { model: params.model, userPrompt: 'Reply OK', maxOutputTokens: 8, timeoutMs: 10_000 },
      });
      return { ok: true, status: 'connected' as const, message: 'Connected to Cohere API', latencyMs: Date.now() - started };
    } catch (err) {
      const status: AiHealthStatus = err instanceof AiAdapterError ? toHealthStatus(err.errorType) : 'provider_error';
      return { ok: false, status, message: (err as Error).message, latencyMs: Date.now() - started };
    }
  }

  async generate(params: { apiKey: string; baseUrl: string; request: AiGenerateRequest }): Promise<AiGenerateResponse> {
    const cleanBase = params.baseUrl.replace(/\/+$/, '');
    const endpoint = cleanBase.endsWith('/chat') ? cleanBase : `${cleanBase}/chat`;
    if (!isSafeExternalUrl(endpoint)) {
      throw new AiAdapterError('Unsafe Cohere URL', 400, 'unsafe_url');
    }

    const messages: Array<{ role: string; content: string }> = [];
    if (params.request.systemPrompt) {
      messages.push({ role: 'system', content: params.request.systemPrompt });
    }
    messages.push({ role: 'user', content: params.request.userPrompt });

    const body: Record<string, unknown> = {
      model: params.request.model,
      messages,
    };
    if (params.request.requireJson) {
      body.response_format = { type: 'json_object' };
    }
    if (params.request.maxOutputTokens !== undefined) body.max_tokens = params.request.maxOutputTokens;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.request.timeoutMs || 25_000);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${params.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const data = (await res.json().catch(() => ({}))) as Record<string, any>;
      if (!res.ok) {
        const msg = data?.message || `HTTP ${res.status}`;
        throw new AiAdapterError(msg, res.status, classifyHttpStatus(res.status), 60);
      }

      const contentParts = data?.message?.content;
      const text = Array.isArray(contentParts)
        ? contentParts.map((c: { text?: string }) => c?.text || '').join('')
        : String(data?.text || '');

      const inTok = data?.usage?.tokens?.input_tokens ?? data?.usage?.billed_units?.input_tokens;
      const outTok = data?.usage?.tokens?.output_tokens ?? data?.usage?.billed_units?.output_tokens;
      const hasExact = typeof inTok === 'number' && typeof outTok === 'number';

      return {
        text,
        inputTokens: hasExact
          ? inTok
          : estimateTokenCount(`${params.request.systemPrompt || ''}\n${params.request.userPrompt}`),
        outputTokens: hasExact ? outTok : estimateTokenCount(text),
        isEstimatedUsage: !hasExact,
        rawModel: params.request.model,
      };
    } catch (err) {
      if (err instanceof AiAdapterError) throw err;
      throw new AiAdapterError((err as Error).message || 'Cohere network error', 503, 'temporarily_unavailable');
    } finally {
      clearTimeout(timer);
    }
  }
}

const ADAPTER_REGISTRY = new Map<string, IAiProviderAdapter>([
  ['gemini', new GeminiAdapter()],
  ['openai_compatible', new OpenAiCompatibleAdapter()],
  ['cloudflare_workers_ai', new CloudflareWorkersAiAdapter()],
  ['cohere', new CohereAdapter()],
]);

export function registerAiAdapter(adapter: IAiProviderAdapter): void {
  ADAPTER_REGISTRY.set(adapter.adapterType, adapter);
}

export function getAiAdapter(adapterType: string): IAiProviderAdapter {
  return ADAPTER_REGISTRY.get(adapterType) || ADAPTER_REGISTRY.get('openai_compatible')!;
}

export function listRegisteredAdapterTypes(): string[] {
  return Array.from(ADAPTER_REGISTRY.keys());
}

export { Type };
