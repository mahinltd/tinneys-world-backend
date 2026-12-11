import { env } from '../../config/env';
import { isSafeExternalUrl } from '../../utils/security';

export interface CourierCreateParcelInput {
  orderNumber: string;
  recipientName: string;
  recipientPhone: string;
  recipientAddress: string;
  division: string;
  district: string;
  upazila: string;
  codAmount: number;
  weightKg: number;
  serviceType?: string;
  note?: string;
}

export interface CourierBookingResponse {
  success: boolean;
  consignmentId: string;
  trackingNumber: string;
  bookingStatus: string;
  deliveryFee?: number;
  raw?: Record<string, unknown>;
  error?: string;
}

export interface CourierTrackingResponse {
  success: boolean;
  status: string;
  message?: string;
  raw?: Record<string, unknown>;
}

export interface ICourierAdapter {
  provider: string;
  testConnection(creds: Record<string, string>, baseUrl?: string): Promise<{ ok: boolean; message: string }>;
  createParcel(
    input: CourierCreateParcelInput,
    creds: Record<string, string>,
    baseUrl?: string
  ): Promise<CourierBookingResponse>;
  trackParcel(
    trackingNumber: string,
    creds: Record<string, string>,
    baseUrl?: string
  ): Promise<CourierTrackingResponse>;
}

function getEnvCreds(provider: string): Record<string, string> {
  switch (provider) {
    case 'steadfast':
      return {
        apiKey: env.couriers.steadfast.apiKey,
        secretKey: env.couriers.steadfast.secretKey,
        baseUrl: env.couriers.steadfast.baseUrl,
      };
    case 'pathao':
      return {
        clientId: env.couriers.pathao.clientId,
        clientSecret: env.couriers.pathao.clientSecret,
        username: env.couriers.pathao.username,
        password: env.couriers.pathao.password,
        storeId: env.couriers.pathao.storeId,
        baseUrl: env.couriers.pathao.baseUrl,
      };
    case 'redx':
      return {
        apiToken: env.couriers.redx.apiToken,
        baseUrl: env.couriers.redx.baseUrl,
      };
    case 'paperfly':
      return {
        username: env.couriers.paperfly.username,
        password: env.couriers.paperfly.password,
        apiKey: env.couriers.paperfly.apiKey,
        baseUrl: env.couriers.paperfly.baseUrl,
      };
    case 'ecourier':
      return {
        apiKey: env.couriers.ecourier.apiKey,
        apiSecret: env.couriers.ecourier.apiSecret,
        userId: env.couriers.ecourier.userId,
        baseUrl: env.couriers.ecourier.baseUrl,
      };
    default:
      return {};
  }
}

class SteadfastAdapter implements ICourierAdapter {
  provider = 'steadfast';

  async testConnection(creds: Record<string, string>, baseUrl?: string) {
    const url = baseUrl || creds.baseUrl || env.couriers.steadfast.baseUrl;
    if (!creds.apiKey || !creds.secretKey) {
      return { ok: false, message: 'Steadfast API key & secret key required' };
    }
    if (!isSafeExternalUrl(url)) return { ok: false, message: 'Invalid courier URL' };
    try {
      const res = await fetch(`${url}/get_balance`, {
        headers: { 'Api-Key': creds.apiKey, 'Secret-Key': creds.secretKey },
      });
      return { ok: res.ok, message: res.ok ? 'Connected to Steadfast' : `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  }

  async createParcel(input: CourierCreateParcelInput, creds: Record<string, string>, baseUrl?: string) {
    const url = baseUrl || creds.baseUrl || env.couriers.steadfast.baseUrl;
    if (!creds.apiKey || !creds.secretKey) {
      throw new Error('Steadfast credentials missing');
    }
    const res = await fetch(`${url}/create_order`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Api-Key': creds.apiKey,
        'Secret-Key': creds.secretKey,
      },
      body: JSON.stringify({
        invoice: input.orderNumber,
        recipient_name: input.recipientName,
        recipient_phone: input.recipientPhone,
        recipient_address: input.recipientAddress,
        cod_amount: input.codAmount,
        note: input.note || '',
      }),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    const consignment = data.consignment || data;
    return {
      success: res.ok && Boolean(consignment?.consignment_id || consignment?.tracking_code),
      consignmentId: String(consignment?.consignment_id || input.orderNumber),
      trackingNumber: String(consignment?.tracking_code || consignment?.consignment_id || input.orderNumber),
      bookingStatus: String(consignment?.status || 'booked'),
      raw: data,
    };
  }

  async trackParcel(trackingNumber: string, creds: Record<string, string>, baseUrl?: string) {
    const url = baseUrl || creds.baseUrl || env.couriers.steadfast.baseUrl;
    const res = await fetch(`${url}/status_by_trackingcode/${encodeURIComponent(trackingNumber)}`, {
      headers: { 'Api-Key': creds.apiKey, 'Secret-Key': creds.secretKey },
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    return {
      success: res.ok,
      status: String(data.delivery_status || 'unknown'),
      raw: data,
    };
  }
}

class PathaoAdapter implements ICourierAdapter {
  provider = 'pathao';

  private async getToken(creds: Record<string, string>, url: string): Promise<string> {
    const res = await fetch(`${url}/aladdin/api/v1/issue-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        username: creds.username,
        password: creds.password,
        grant_type: 'password',
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { access_token?: string };
    if (!res.ok || !data.access_token) throw new Error('Pathao token exchange failed');
    return data.access_token;
  }

  async testConnection(creds: Record<string, string>, baseUrl?: string) {
    const url = baseUrl || creds.baseUrl || env.couriers.pathao.baseUrl;
    if (!creds.clientId || !creds.clientSecret) {
      return { ok: false, message: 'Pathao credentials required' };
    }
    try {
      await this.getToken(creds, url);
      return { ok: true, message: 'Connected to Pathao Courier' };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  }

  async createParcel(input: CourierCreateParcelInput, creds: Record<string, string>, baseUrl?: string) {
    const url = baseUrl || creds.baseUrl || env.couriers.pathao.baseUrl;
    const token = await this.getToken(creds, url);
    const res = await fetch(`${url}/aladdin/api/v1/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        store_id: Number(creds.storeId || 0),
        merchant_order_id: input.orderNumber,
        recipient_name: input.recipientName,
        recipient_phone: input.recipientPhone,
        recipient_address: input.recipientAddress,
        delivery_type: 48,
        item_type: 2,
        item_quantity: 1,
        item_weight: input.weightKg || 0.5,
        amount_to_collect: input.codAmount,
        special_instruction: input.note || '',
      }),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    const consignmentId = String(data?.data?.consignment_id || input.orderNumber);
    return {
      success: res.ok,
      consignmentId,
      trackingNumber: consignmentId,
      bookingStatus: String(data?.data?.order_status || 'booked'),
      deliveryFee: Number(data?.data?.delivery_fee || 0),
      raw: data,
    };
  }

  async trackParcel(trackingNumber: string, creds: Record<string, string>, baseUrl?: string) {
    const url = baseUrl || creds.baseUrl || env.couriers.pathao.baseUrl;
    const token = await this.getToken(creds, url);
    const res = await fetch(`${url}/aladdin/api/v1/orders/${encodeURIComponent(trackingNumber)}/info`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    return {
      success: res.ok,
      status: String(data?.data?.order_status || 'unknown'),
      raw: data,
    };
  }
}

class GenericHttpCourierAdapter implements ICourierAdapter {
  constructor(public provider: string, private defaultBaseUrl: string) {}

  async testConnection(creds: Record<string, string>, baseUrl?: string) {
    const url = baseUrl || creds.baseUrl || this.defaultBaseUrl;
    const hasToken = Boolean(creds.apiToken || creds.apiKey || creds.username);
    if (!hasToken) return { ok: false, message: `${this.provider} credentials required` };
    if (!isSafeExternalUrl(url)) return { ok: false, message: 'Unsafe courier URL' };
    return { ok: true, message: `${this.provider} credentials & URL validated` };
  }

  async createParcel(input: CourierCreateParcelInput, creds: Record<string, string>, baseUrl?: string) {
    const url = baseUrl || creds.baseUrl || this.defaultBaseUrl;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (creds.apiToken) headers['API-ACCESS-TOKEN'] = `Bearer ${creds.apiToken}`;
    if (creds.apiKey) headers['API-KEY'] = creds.apiKey;
    if (creds.apiSecret) headers['API-SECRET'] = creds.apiSecret;
    if (creds.userId) headers['USER-ID'] = creds.userId;

    const res = await fetch(`${url}/parcel`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        customer_name: input.recipientName,
        customer_phone: input.recipientPhone,
        delivery_area: input.upazila,
        customer_address: input.recipientAddress,
        merchant_invoice_id: input.orderNumber,
        cash_collection_amount: input.codAmount,
        parcel_weight: Math.round((input.weightKg || 0.5) * 1000),
        instruction: input.note || '',
      }),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    const trackingId = String(data.tracking_id || data.ID || data.id || input.orderNumber);
    return {
      success: res.ok,
      consignmentId: trackingId,
      trackingNumber: trackingId,
      bookingStatus: 'booked',
      raw: data,
    };
  }

  async trackParcel(trackingNumber: string, creds: Record<string, string>, baseUrl?: string) {
    const url = baseUrl || creds.baseUrl || this.defaultBaseUrl;
    const headers: Record<string, string> = {};
    if (creds.apiToken) headers['API-ACCESS-TOKEN'] = `Bearer ${creds.apiToken}`;
    if (creds.apiKey) headers['API-KEY'] = creds.apiKey;
    const res = await fetch(`${url}/parcel/info/${encodeURIComponent(trackingNumber)}`, { headers });
    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    return {
      success: res.ok,
      status: String(data?.parcel?.status || data?.status || 'in_transit'),
      raw: data,
    };
  }
}

const ADAPTER_REGISTRY: Record<string, ICourierAdapter> = {
  steadfast: new SteadfastAdapter(),
  pathao: new PathaoAdapter(),
  redx: new GenericHttpCourierAdapter('redx', env.couriers.redx.baseUrl),
  paperfly: new GenericHttpCourierAdapter('paperfly', env.couriers.paperfly.baseUrl),
  ecourier: new GenericHttpCourierAdapter('ecourier', env.couriers.ecourier.baseUrl),
  custom: new GenericHttpCourierAdapter('custom', ''),
};

export function getCourierAdapter(provider: string): ICourierAdapter {
  return ADAPTER_REGISTRY[provider] || ADAPTER_REGISTRY.custom;
}

export function mergeCourierCredentials(provider: string, dbCreds: Record<string, string>): Record<string, string> {
  return { ...getEnvCreds(provider), ...dbCreds };
}
