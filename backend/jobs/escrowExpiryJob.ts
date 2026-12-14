import cron from 'node-cron';
import prisma from '@/lib/prisma';
import { runWithCronLock } from '@/lib/cronLock';
import { logger } from '@/lib/logger';
import { EscrowProvider } from '@/services/escrowProvider';
import { WhatsAppService } from '@/services/whatsappService';

/**
 * Escrow Lifecycle, Auto-Release & Anti-Buyer-Fraud Cron Job
 * - Expires unpaid PENDING_FUNDING deals after 24h
 * - Auto-releases DISPATCHED deals past autoReleaseAt (silence = approval)
 * - Auto-releases DISPUTED deals if buyer fails to submit photo/video proof within 24h (penalizes fake disputers)
 * - Auto-releases delivery fee if buyer ghosts rider for > 2 hours after rider arrival
 */
export function startEscrowExpiryJob() {
    cron.schedule('*/5 * * * *', async () => {
        await runWithCronLock('cron:escrow_lifecycle', 240, async () => {
            const now = new Date();

            // 1. Expire stale unfunded deals
            const expired = await prisma.escrowDeal.updateMany({
                where: {
                    status: 'PENDING_FUNDING',
                    fundingExpiresAt: { lt: now }
                },
                data: { status: 'EXPIRED' }
            });
            if (expired.count > 0) {
                logger.info('Expired unfunded escrow deals', { count: expired.count });
            }

            // 2. Layer 1 Defense: Auto-Release Timer (Buyer silence = approval)
            const autoReleaseDeals = await prisma.escrowDeal.findMany({
                where: {
                    status: 'DISPATCHED',
                    autoReleaseAt: { lt: now }
                }
            });
            for (const deal of autoReleaseDeals) {
                const res = await EscrowProvider.autoReleaseToSeller(deal.id, '48h/Timer Auto-Release');
                if (res) {
                    await Promise.allSettled([
                        WhatsAppService.sendInteractiveCard(
                            deal.sellerPhone,
                            `💰 *${deal.orderTag} Auto-Released!* Inspection window ended with no dispute. ₦${res.sellerPayoutAmount.toLocaleString()} sent to your bank. Receipt: ${res.receiptNumber}`
                        ),
                        WhatsAppService.sendInteractiveCard(
                            deal.buyerPhone,
                            `✅ *${deal.orderTag}* inspection window ended with no dispute—funds have been released to the seller.`
                        )
                    ]);
                }
            }

            // 3. Dispatch SLA: seller missed 48h from settlement.
            const paidDeals = await prisma.escrowDeal.findMany({
                where: { status: 'SETTLED_LOCKED' }
            });
            for (const deal of paidDeals) {
                const metadata = typeof deal.metadata === 'object' && deal.metadata !== null
                    ? deal.metadata as Record<string, any>
                    : {};
                const deadline = typeof metadata.dispatchSlaDeadline === 'string'
                    ? new Date(metadata.dispatchSlaDeadline)
                    : null;

                if (deadline && deadline.getTime() <= now.getTime() && !metadata.dispatchSlaNotifiedAt) {
                    await prisma.escrowDeal.update({
                        where: { id: deal.id },
                        data: {
                            metadata: {
                                ...metadata,
                                dispatchSlaNotifiedAt: now.toISOString()
                            }
                        }
                    });
                    await WhatsAppService.sendInteractiveCard(
                        deal.buyerPhone,
                        `⏰ *Dispatch deadline missed for ${deal.orderTag}.* The seller has not marked the item dispatched within 48 hours.`,
                        [{ id: `CANCEL_REFUND_${deal.reference}`, title: 'Cancel & Request Refund' }]
                    );
                }
            }

            // 4. Layer 3 Defense: Dispute opened, but buyer sent NO photo/video proof within 24h
            const unprovedDisputes = await prisma.escrowDeal.findMany({
                where: {
                    status: 'DISPUTED',
                    disputeProofDeadline: { lt: now }
                },
                include: { dispute: true }
            });
            for (const deal of unprovedDisputes) {
                if (deal.dispute?.status === 'OPEN') {
                    const res = await EscrowProvider.autoReleaseToSeller(deal.id, 'No dispute proof within 24h');
                    await prisma.dispute.update({
                        where: { id: deal.dispute.id },
                        data: {
                            status: 'RESOLVED_PAYOUT',
                            resolutionNotes: 'Buyer failed to upload photo/video proof within 24 hours.',
                            resolvedAt: now
                        }
                    });
                    if (deal.buyerId) {
                        const buyer = await prisma.user.update({
                            where: { id: deal.buyerId },
                            data: {
                                falseDisputeCount: { increment: 1 },
                                buyerTrustScore: { decrement: 20 }
                            }
                        });
                        if (buyer.falseDisputeCount >= 3) {
                            await prisma.user.update({ where: { id: buyer.id }, data: { canReport: false } });
                        }
                    }
                    if (res) {
                        await WhatsAppService.sendInteractiveCard(
                            deal.sellerPhone,
                            `💰 *${deal.orderTag} Released!* Buyer failed to submit dispute proof within 24h. ₦${res.sellerPayoutAmount.toLocaleString()} paid.`
                        );
                    }
                }
            }

            // 4. Rider-ghosting protection (2 hours after riderArrivedAt)
            const twoHoursAgo = new Date(now.getTime() - 2 * 60 * 60 * 1000);
            const ghostedDeals = await prisma.escrowDeal.findMany({
                where: {
                    status: 'DISPATCHED',
                    riderArrivedAt: { lt: twoHoursAgo },
                    deliveryFee: { gt: 0 }
                }
            });

            for (const deal of ghostedDeals) {
                await prisma.$transaction(async (tx) => {
                    await tx.escrowDeal.update({
                        where: { id: deal.id },
                        data: { status: 'REFUNDED' }
                    });
                    await tx.ledgerEntry.createMany({
                        data: [
                            {
                                dealId: deal.id,
                                type: 'DELIVERY_FEE',
                                direction: 'DEBIT',
                                amount: deal.deliveryFee,
                                description: `Auto-released rider logistics fee (buyer unavailable) for ${deal.orderTag}`
                            },
                            {
                                dealId: deal.id,
                                type: 'BUYER_REFUND',
                                direction: 'DEBIT',
                                amount: deal.itemAmount,
                                description: `Item principal refunded after rider-ghosting settlement for ${deal.orderTag}`
                            }
                        ]
                    });
                });
                logger.info('Processed rider-ghosting protection', { dealReference: deal.reference });
            }
        });
    });
}
