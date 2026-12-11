import { env } from '../../config/env';
import { isSafeExternalUrl } from '../../utils/security';

export interface SmsDispatchResult {
  sent: boolean;
  provider: string;
  providerMessageId?: string;
  error?: string;
}

export async function dispatchSms(options: {
  mobile: string;
  message: string;
  providerOverride?: string;
  apiUrlOverride?: string;
  apiKeyOverride?: string;
  senderIdOverride?: string;
}): Promise<SmsDispatchResult> {
  const provider = options.providerOverride || env.sms.provider;
  const apiUrl = options.apiUrlOverride || env.sms.apiUrl;
  const apiKey = options.apiKeyOverride || env.sms.apiKey;
  const senderId = options.senderIdOverride || env.sms.senderId;

  if (!provider || provider === 'none' || !apiUrl || !apiKey) {
    return {
      sent: false,
      provider: provider || 'none',
      error: 'SMS gateway not configured',
    };
  }

  if (!isSafeExternalUrl(apiUrl)) {
    return {
      sent: false,
      provider,
      error: 'Unsafe SMS gateway URL blocked',
    };
  }

  try {
    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        api_key: apiKey,
        senderid: senderId,
        number: options.mobile,
        message: options.message,
      }),
    });

    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return {
      sent: res.ok,
      provider,
      providerMessageId: String(data.message_id || data.id || ''),
      error: res.ok ? undefined : `SMS HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      sent: false,
      provider,
      error: err instanceof Error ? err.message : 'SMS request error',
    };
  }
}

export async function dispatchWhatsAppMessage(options: {
  mobile: string;
  text: string;
}): Promise<SmsDispatchResult> {
  if (!env.sms.whatsappApiUrl || !env.sms.whatsappAccessToken) {
    return {
      sent: false,
      provider: 'whatsapp',
      error: 'WhatsApp API not configured',
    };
  }
  if (!isSafeExternalUrl(env.sms.whatsappApiUrl)) {
    return { sent: false, provider: 'whatsapp', error: 'Unsafe WhatsApp API URL' };
  }

  try {
    const res = await fetch(env.sms.whatsappApiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.sms.whatsappAccessToken}`,
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: options.mobile,
        type: 'text',
        text: { body: options.text },
      }),
    });
    return {
      sent: res.ok,
      provider: 'whatsapp',
      error: res.ok ? undefined : `WhatsApp HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      sent: false,
      provider: 'whatsapp',
      error: err instanceof Error ? err.message : 'WhatsApp dispatch error',
    };
  }
}
