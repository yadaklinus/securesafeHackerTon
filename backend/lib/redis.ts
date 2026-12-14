import 'dotenv/config';
import { createClient } from 'redis';

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';

export const redisClient = createClient({
    url: redisUrl,
    pingInterval: 240_000, // Keep Upstash TLS connection alive
    socket: {
        reconnectStrategy: (retries) => Math.min(retries * 100, 3000)
    }
});

redisClient.on('error', (err: any) => {
    const detail = err?.message || err?.code || (err?.errors?.[0]?.message) || String(err);
    console.error('[Redis Client Error]:', detail);
});

export async function ensureRedisConnected() {
    if (!redisClient.isOpen) {
        await redisClient.connect();
    }
    return redisClient;
}

/**
 * Atomic SET NX idempotency key guard for webhook & payout deduplication.
 * Returns true if lock acquired (first time), false if already processed.
 */
export async function acquireIdempotencyLock(key: string, ttlSeconds = 86400): Promise<boolean> {
    try {
        await ensureRedisConnected();
        const result = await redisClient.set(`idem:${key}`, '1', {
            NX: true,
            EX: ttlSeconds
        });
        return result === 'OK';
    } catch (error: any) {
        console.warn('[Redis Idempotency Fallback]:', error.message);
        return true; // Fall back to DB unique constraints when Redis is unavailable
    }
}

export default redisClient;
