import cron from 'node-cron';
import prisma from '@/lib/prisma';
import { runWithCronLock } from '@/lib/cronLock';
import { logger } from '@/lib/logger';

/**
 * Daily cleanup of expired refresh tokens and old processed webhook logs
 */
export function startCleanupJob() {
    cron.schedule('0 3 * * *', async () => {
        await runWithCronLock('cron:daily_cleanup', 600, async () => {
            const now = new Date();
            const deletedTokens = await prisma.refreshToken.deleteMany({
                where: {
                    OR: [{ expiresAt: { lt: now } }, { revoked: true, revokedAt: { lt: new Date(now.getTime() - 7 * 86400_000) } }]
                }
            });

            logger.info('Daily token cleanup completed', { deletedTokens: deletedTokens.count });
        });
    });
}
