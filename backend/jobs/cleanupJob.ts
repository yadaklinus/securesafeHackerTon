import cron from 'node-cron';
import prisma from '@/lib/prisma';
import { runWithCronLock } from '@/lib/cronLock';
import { logger } from '@/lib/logger';

/**
 * Daily cleanup of expired auth tokens and old processed webhook logs
 */
export function startCleanupJob() {
    cron.schedule('0 3 * * *', async () => {
        await runWithCronLock('cron:daily_cleanup', 600, async () => {
            const now = new Date();
            const staleUsed = new Date(now.getTime() - 86400_000);

            const [deletedTokens, deletedLoginTokens, deletedPinTokens] = await Promise.all([
                prisma.refreshToken.deleteMany({
                    where: {
                        OR: [{ expiresAt: { lt: now } }, { revoked: true, revokedAt: { lt: new Date(now.getTime() - 7 * 86400_000) } }]
                    }
                }),
                prisma.loginToken.deleteMany({
                    where: {
                        OR: [{ expiresAt: { lt: now } }, { usedAt: { lt: staleUsed } }]
                    }
                }),
                prisma.pinSetupToken.deleteMany({
                    where: {
                        OR: [{ expiresAt: { lt: now } }, { usedAt: { lt: staleUsed } }]
                    }
                })
            ]);

            logger.info('Daily token cleanup completed', {
                deletedTokens: deletedTokens.count,
                deletedLoginTokens: deletedLoginTokens.count,
                deletedPinTokens: deletedPinTokens.count
            });
        });
    });
}
