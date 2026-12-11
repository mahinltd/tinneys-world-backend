import { GoogleGenAI, Type } from '@google/genai';
import { env } from '../../config/env';
import { AppError } from '../../middleware/errorHandler';

export const AI_MODEL = 'gemini-4-hydrogen';

export function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new AppError(
      503,
      'Gemini AI service is not configured in environment variables (GEMINI_API_KEY).',
      'AI_NOT_CONFIGURED'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function getAiHealth() {
  const providersConfigured = {
    gemini: Boolean(env.ai.geminiApiKey.trim()),
    groq: Boolean(env.ai.groqApiKey.trim()),
    openrouter: Boolean(env.ai.openrouterApiKey.trim()),
    cloudflare: Boolean(env.ai.cloudflareApiToken.trim() && env.ai.cloudflareAccountId.trim()),
    cohere: Boolean(env.ai.cohereApiKey.trim()),
    sambanova: Boolean(env.ai.sambanovaApiKey.trim()),
    nvidia_nim: Boolean(env.ai.nvidiaNimApiKey.trim()),
  };
  const anyEnvConfigured = Object.values(providersConfigured).some(Boolean);

  return {
    configured: providersConfigured.gemini || anyEnvConfigured,
    model: AI_MODEL,
    multiProviderArchitecture: true,
    envProvidersConfigured: providersConfigured,
  };
}

export { Type };
