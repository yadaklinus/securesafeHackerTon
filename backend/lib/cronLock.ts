import { redisClient } from '@/lib/redis';

export async function runWithCronLock(
    lockKey: string,
    ttlSeconds: number,
    jobFunction: () => Promise<void>
): Promise<boolean> {
    try {
        if (!redisClient.isOpen) {
            await redisClient.connect();
        }

        const acquired = await redisClient.set(lockKey, 'LOCKED', {
            NX: true,
            EX: ttlSeconds
        });

        if (!acquired) {
            console.log(`[Cron Lock] Job '${lockKey}' already running or executed on another instance. Skipping.`);
            return false;
        }

        console.log(`[Cron Lock] Acquired lock for '${lockKey}'. Executing...`);
        await jobFunction();
        console.log(`[Cron Lock] Completed '${lockKey}'.`);
        return true;
    } catch (error: any) {
        console.error(`[Cron Lock Error] Failed executing '${lockKey}':`, error.message);
        return false;
    }
}
