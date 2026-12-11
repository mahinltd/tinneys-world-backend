import Redis from 'ioredis';
import { env } from '../../config/env';

interface MemoryEntry {
  value: string;
  expiresAt: number | null;
}

class InMemoryFallbackStore {
  private map = new Map<string, MemoryEntry>();

  get(key: string): string | null {
    const entry = this.map.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && Date.now() > entry.expiresAt) {
      this.map.delete(key);
      return null;
    }
    return entry.value;
  }

  set(key: string, value: string, ttlSeconds?: number): void {
    this.map.set(key, {
      value,
      expiresAt: ttlSeconds ? Date.now() + ttlSeconds * 1000 : null,
    });
  }

  del(key: string): void {
    this.map.delete(key);
  }

  delByPrefix(prefix: string): number {
    let count = 0;
    for (const key of this.map.keys()) {
      if (key.startsWith(prefix)) {
        this.map.delete(key);
        count++;
      }
    }
    return count;
  }

  incrWithWindow(key: string, windowMs: number): { count: number; resetAt: number } {
    const existing = this.map.get(key);
    const now = Date.now();
    if (!existing || (existing.expiresAt !== null && now > existing.expiresAt)) {
      const resetAt = now + windowMs;
      this.map.set(key, { value: '1', expiresAt: resetAt });
      return { count: 1, resetAt };
    }
    const nextCount = (Number.parseInt(existing.value, 10) || 0) + 1;
    this.map.set(key, { value: String(nextCount), expiresAt: existing.expiresAt });
    return { count: nextCount, resetAt: existing.expiresAt ?? now + windowMs };
  }
}

let redisClient: Redis | null = null;
let redisConnected = false;
const memoryFallback = new InMemoryFallbackStore();

export async function connectRedis(): Promise<void> {
  if (!env.redis.url) {
    console.warn('[Redis] REDIS_URL not set. Using in-memory cache/rate-limit fallback.');
    return;
  }
  try {
    redisClient = new Redis(env.redis.url, {
      keyPrefix: env.redis.keyPrefix,
      maxRetriesPerRequest: 2,
      lazyConnect: true,
    });
    redisClient.on('connect', () => {
      redisConnected = true;
      console.log('[Redis] Connected.');
    });
    redisClient.on('error', (err) => {
      redisConnected = false;
      console.warn('[Redis] Error:', err.message);
    });
    await redisClient.connect();
  } catch (err) {
    redisConnected = false;
    console.warn('[Redis] Failed to connect, falling back to memory store:', (err as Error).message);
  }
}

export async function disconnectRedis(): Promise<void> {
  if (redisClient) {
    await redisClient.quit().catch(() => {});
    redisClient = null;
    redisConnected = false;
  }
}

export async function cacheGet<T = unknown>(key: string): Promise<T | null> {
  if (redisClient && redisConnected) {
    const raw = await redisClient.get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }
  const raw = memoryFallback.get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function cacheSet(key: string, value: unknown, ttlSeconds = 300): Promise<void> {
  const serialized = JSON.stringify(value);
  if (redisClient && redisConnected) {
    await redisClient.set(key, serialized, 'EX', ttlSeconds);
    return;
  }
  memoryFallback.set(key, serialized, ttlSeconds);
}

export async function cacheDel(key: string): Promise<void> {
  if (redisClient && redisConnected) {
    await redisClient.del(key);
    return;
  }
  memoryFallback.del(key);
}

export async function cacheInvalidatePrefix(prefix: string): Promise<void> {
  if (redisClient && redisConnected) {
    const fullPrefix = `${env.redis.keyPrefix}${prefix}`;
    const keys = await redisClient.keys(`${fullPrefix}*`);
    if (keys.length > 0) {
      const stripped = keys.map((k) => k.replace(env.redis.keyPrefix, ''));
      await redisClient.del(...stripped);
    }
    return;
  }
  memoryFallback.delByPrefix(prefix);
}

export async function incrementRateCounter(
  key: string,
  windowMs: number
): Promise<{ count: number; resetAt: number }> {
  if (redisClient && redisConnected) {
    const count = await redisClient.incr(key);
    if (count === 1) {
      await redisClient.pexpire(key, windowMs);
    }
    const pttl = await redisClient.pttl(key);
    return {
      count,
      resetAt: Date.now() + Math.max(pttl, 1000),
    };
  }
  return memoryFallback.incrWithWindow(key, windowMs);
}

export function getRedisHealth() {
  return {
    configured: Boolean(env.redis.url),
    connected: redisConnected,
    mode: redisConnected ? 'redis' : 'in-memory-fallback',
  };
}
