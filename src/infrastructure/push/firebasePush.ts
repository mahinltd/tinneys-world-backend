import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { env } from '../../config/env';

let firebaseInitialized = false;

export function initFirebaseAdmin(): boolean {
  if (firebaseInitialized) return true;
  if (!env.firebase.projectId || !env.firebase.clientEmail || !env.firebase.privateKey) {
    return false;
  }

  try {
    if (getApps().length === 0) {
      initializeApp({
        credential: cert({
          projectId: env.firebase.projectId,
          clientEmail: env.firebase.clientEmail,
          privateKey: env.firebase.privateKey,
        }),
      });
    }
    firebaseInitialized = true;
    return true;
  } catch (err) {
    console.warn('[Firebase] Initialization failed:', (err as Error).message);
    return false;
  }
}

export async function sendPushNotification(options: {
  tokens: string[];
  title: string;
  body: string;
  data?: Record<string, string>;
  imageUrl?: string;
}): Promise<{
  successCount: number;
  failureCount: number;
  error?: string;
}> {
  if (!options.tokens.length) {
    return { successCount: 0, failureCount: 0, error: 'No device tokens provided' };
  }

  if (!initFirebaseAdmin()) {
    return {
      successCount: 0,
      failureCount: options.tokens.length,
      error: 'Firebase credentials not configured in .env',
    };
  }

  try {
    const response = await getMessaging().sendEachForMulticast({
      tokens: options.tokens,
      notification: {
        title: options.title,
        body: options.body,
        imageUrl: options.imageUrl,
      },
      data: options.data,
      webpush: {
        fcmOptions: {
          link: options.data?.url || env.frontendUrl,
        },
      },
    });

    return {
      successCount: response.successCount,
      failureCount: response.failureCount,
    };
  } catch (err) {
    return {
      successCount: 0,
      failureCount: options.tokens.length,
      error: err instanceof Error ? err.message : 'Firebase push failed',
    };
  }
}

export function getFirebaseHealth() {
  return {
    configured: Boolean(
      env.firebase.projectId && env.firebase.clientEmail && env.firebase.privateKey
    ),
    initialized: firebaseInitialized,
  };
}
