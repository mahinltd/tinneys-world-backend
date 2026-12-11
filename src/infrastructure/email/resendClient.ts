import { Resend } from 'resend';
import { env } from '../../config/env';

let resendInstance: Resend | null = null;

function getResend(): Resend | null {
  if (!env.resend.apiKey) return null;
  if (!resendInstance) {
    resendInstance = new Resend(env.resend.apiKey);
  }
  return resendInstance;
}

export interface SendEmailPayload {
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  from?: string;
}

export async function sendEmailViaResend(payload: SendEmailPayload): Promise<{
  sent: boolean;
  messageId?: string;
  error?: string;
}> {
  const client = getResend();
  if (!client) {
    return {
      sent: false,
      error: 'RESEND_API_KEY not configured',
    };
  }

  try {
    const response = await client.emails.send({
      from: payload.from || env.resend.fromEmail,
      to: payload.to,
      subject: payload.subject,
      html: payload.html,
      text: payload.text,
    });

    if (response.error) {
      return { sent: false, error: response.error.message };
    }
    return { sent: true, messageId: response.data?.id };
  } catch (err) {
    return {
      sent: false,
      error: err instanceof Error ? err.message : 'Resend dispatch error',
    };
  }
}

export function getResendHealth() {
  return {
    configured: Boolean(env.resend.apiKey),
    fromEmail: env.resend.fromEmail,
  };
}
