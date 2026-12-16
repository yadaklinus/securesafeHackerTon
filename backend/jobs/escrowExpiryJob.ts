import cron from 'node-cron';
import prisma from '@/lib/prisma';
import { runWithCronLock } from '@/lib/cronLock';
import { logger } from '@/lib/logger';
import { EscrowProvider } from '@/services/escrowProvider';
import { WhatsAppService } from '@/services/whatsappService';

function payoutMessage(orderTag: string, amount: number, status: string, receiptNumber?: string | null): string {
    if (status === 'SUCCESS') {
        return `💰 *${orderTag} Auto-Released!* Inspection window ended with no dispute. ₦${amount.toLocaleString()} sent to your bank.${receiptNumber ? ` Receipt: ${receiptNumber}` : ''}`;
    }
    if (status === 'PENDING' || status === 'PROCESSING') {
        return `⏳ *${orderTag} release approved.* ₦${amount.toLocaleString()} is being transferred to your payout account. You will be notified when the bank confirms it.`;
    }
    return `⚠️ *${orderTag} release approved*, but the payout could not be sent yet. Please check your payout bank details or contact support.`;
}

function refundMessage(orderTag: string, amount: number, status: string): string {
    if (status === 'SUCCESS') {
        return `✅ *${orderTag} refunded.* ₦${amount.toLocaleString()} has been returned to your original payment method.`;
    }
    if (status === 'PENDING' || status === 'PROCESSING') {
        return `⏳ *${orderTag} refund approved.* ₦${amount.toLocaleString()} is being returned to your payment method. Bank posting can take a few working days.`;
    }
    return `⚠️ *${orderTag} refund approved*, but the processor has not confirmed it yet. Our team is monitoring it and will retry automatically.`;
}

/**
 * Escrow Lifecycle, Auto-Release & Anti-Buyer-Fraud Cron Job
 * - Expires unpaid PENDING_FUNDING deals after 24h
 * - Auto-releases DISPATCHED deals past autoReleaseAt (silence = approval)
 * - Auto-releases DISPUTED deals if buyer fails to submit photo/video proof within 24h (penalizes fake disputers)
 * - Refunds the buyer's item + platform fee if the buyer ghosts the rider for > 2 hours
 * - Reconciles queued vendor payouts and buyer refunds with the processor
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
                            payoutMessage(
                                deal.orderTag,
                                res.sellerPayoutAmount,
                                res.payout.status,
                                res.receiptNumber
                            )
                        ),
                        WhatsAppService.sendInteractiveCard(
                            deal.buyerPhone,
                            res.payout.status === 'SUCCESS'
                                ? `✅ *${deal.orderTag}* inspection window ended with no dispute—funds have been released to the seller.`
                                : `✅ *${deal.orderTag}* inspection window ended with no dispute—release is approved and the seller's payout is being processed.`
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
                    if (!res) {
                        // The deal changed state (e.g. proof arrived, or another
                        // worker resolved it) between the query and the action.
                        // Never penalize a buyer or resolve a dispute unless the
                        // seller's release was actually authorized.
                        logger.warn('Skipped unproved-dispute auto-release; deal state changed', {
                            dealReference: deal.reference
                        });
                        continue;
                    }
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
                    await WhatsAppService.sendInteractiveCard(
                        deal.sellerPhone,
                        payoutMessage(
                            deal.orderTag,
                            res.sellerPayoutAmount,
                            res.payout.status,
                            res.receiptNumber
                        )
                    );
                }
            }

            // 5. Rider-ghosting protection (2 hours after riderArrivedAt).
            // The buyer is refunded the item + platform fee; the delivery fee is
            // retained for the rider. REFUNDED is only written after the
            // processor confirms the money actually returned.
            const twoHoursAgo = new Date(now.getTime() - 2 * 60 * 60 * 1000);
            const ghostedDeals = await prisma.escrowDeal.findMany({
                where: {
                    status: 'DISPATCHED',
                    riderArrivedAt: { lt: twoHoursAgo },
                    deliveryFee: { gt: 0 }
                }
            });

            for (const deal of ghostedDeals) {
                try {
                    const result = await EscrowProvider.refundRiderGhostedDeal(
                        deal,
                        'Rider-ghosting protection: buyer unavailable after rider arrival'
                    );
                    await Promise.allSettled([
                        WhatsAppService.sendInteractiveCard(
                            deal.buyerPhone,
                            refundMessage(deal.orderTag, result.refundAmount, result.refund.status)
                        ),
                        WhatsAppService.sendInteractiveCard(
                            deal.sellerPhone,
                            `ℹ️ ${deal.orderTag}: the buyer was unavailable after the rider arrived. The item amount is being refunded to the buyer; the delivery fee is retained for the rider.`
                        )
                    ]);
                    logger.info('Processed rider-ghosting protection', {
                        dealReference: deal.reference,
                        refundStatus: result.refund.status
                    });
                } catch (error: any) {
                    logger.error('Rider-ghosting refund failed', {
                        dealReference: deal.reference,
                        error: error?.message
                    });
                }
            }

            // 6. Reconcile queued transfers and refunds with the processor.
            await EscrowProvider.reconcilePayouts(10);
            await EscrowProvider.reconcileRefunds(10);
        });
    });
}
