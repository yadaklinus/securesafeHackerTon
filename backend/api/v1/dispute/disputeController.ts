import { Request, Response } from 'express';
import { z } from 'zod';
import prisma from '@/lib/prisma';
import { DisputeProvider } from '@/services/disputeProvider';
import { EscrowProvider } from '@/services/escrowProvider';
import { ForensicsProvider } from '@/services/forensicsProvider';
import { WhatsAppService } from '@/services/whatsappService';
import { getDealParticipantRole, samePhone } from '@/lib/dealAccess';
import { normalizePhone, phoneVariants } from '@/lib/magicLink';

export const dispatchSchema = z.object({
    riderPhone: z.string().min(10).max(20).optional()
});

export const raiseDisputeSchema = z.object({
    dealReference: z.string().min(5),
    raisedByPhone: z.string().min(10).max(20),
    reason: z.string().min(5).max(500),
    evidenceMediaId: z.string().optional()
});

export const submitEvidenceSchema = z.object({
    note: z.string().trim().min(2).max(500),
    mediaType: z.enum(['crack', 'bubblewrap', 'photo']).optional()
});

export const resolveDisputeSchema = z.object({
    outcome: z.enum(['RESOLVED_REFUND', 'RESOLVED_PAYOUT']),
    resolutionNotes: z.string().min(3).max(500)
});

export async function markDispatched(req: Request, res: Response) {
    const reference = String(req.params.reference);
    const parsed = dispatchSchema.safeParse(req.body || {});
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Validation failed', errors: parsed.error.issues });
    }

    try {
        const deal = await prisma.escrowDeal.findUnique({ where: { reference } });
        if (!deal) {
            return res.status(404).json({ status: 'ERROR', message: 'Escrow deal not found.' });
        }

        const role = getDealParticipantRole(deal, req.user);
        if (!role) {
            return res.status(403).json({ status: 'ERROR', message: 'You do not have access to this deal.' });
        }
        if (role === 'BUYER') {
            return res.status(403).json({ status: 'ERROR', message: 'Only the seller can mark a deal as dispatched.' });
        }

        const result = await DisputeProvider.markDispatched(reference, parsed.data.riderPhone);
        const deadlineStr = result.deal.autoReleaseAt
            ? result.deal.autoReleaseAt.toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' })
            : `in ${result.windowHours}h`;

        await WhatsAppService.sendInteractiveCard(
            result.deal.buyerPhone,
            `🚚 *${result.deal.orderTag}* (${result.deal.itemTitle}) is on the way!\n\n` +
                `⏱️ *Auto-Release Timer (${result.windowHours}h):* If you do not open a dispute with photo proof before *${deadlineStr}*, ₦${Number(result.deal.itemAmount).toLocaleString()} auto-releases to the seller.\n\n` +
                `Once inspected, reply with your *4-digit Release PIN* to pay immediately.`
        ).catch(() => null);

        return res.status(200).json({ status: 'OK', message: 'Deal marked as dispatched.', data: result });
    } catch (error: any) {
        return res.status(400).json({ status: 'ERROR', message: error.message });
    }
}

export async function markRiderArrived(req: Request, res: Response) {
    const reference = String(req.params.reference);
    try {
        const existing = await prisma.escrowDeal.findUnique({ where: { reference } });
        if (!existing) {
            return res.status(404).json({ status: 'ERROR', message: 'Escrow deal not found.' });
        }

        const role = getDealParticipantRole(existing, req.user);
        if (!role) {
            return res.status(403).json({ status: 'ERROR', message: 'You do not have access to this deal.' });
        }
        if (role === 'BUYER') {
            return res.status(403).json({ status: 'ERROR', message: 'Only the seller can record rider arrival.' });
        }

        const deal = await DisputeProvider.recordRiderArrival(reference);
        await WhatsAppService.sendInteractiveCard(
            deal.buyerPhone,
            `📍 Your rider has arrived with *${deal.orderTag}* (${deal.itemTitle}). Please meet the rider and reply with your *4-digit Release PIN* after inspection.`
        ).catch(() => null);

        return res.status(200).json({
            status: 'OK',
            message: 'Rider arrival recorded. 2-hour buyer-ghosting protection timer active.',
            data: deal
        });
    } catch (error: any) {
        return res.status(400).json({ status: 'ERROR', message: error.message });
    }
}

export async function raiseDispute(req: Request, res: Response) {
    const parsed = raiseDisputeSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Validation failed', errors: parsed.error.issues });
    }

    try {
        const deal = await prisma.escrowDeal.findUnique({
            where: { reference: parsed.data.dealReference }
        });
        if (!deal) {
            return res.status(404).json({ status: 'ERROR', message: 'Escrow deal not found.' });
        }

        const role = getDealParticipantRole(deal, req.user);
        if (!role) {
            return res.status(403).json({ status: 'ERROR', message: 'You do not have access to this deal.' });
        }

        if (role !== 'ADMIN') {
            const accountPhones = [req.user?.phone, req.user?.whatsappId].filter(Boolean) as string[];
            const requestedPhone = normalizePhone(parsed.data.raisedByPhone);
            const ownsPhone = accountPhones.length
                ? accountPhones.some((phone) => normalizePhone(phone) === requestedPhone)
                : samePhone(
                      parsed.data.raisedByPhone,
                      role === 'BUYER' ? deal.buyerPhone : deal.sellerPhone
                  );

            if (!ownsPhone) {
                return res.status(403).json({
                    status: 'ERROR',
                    message: 'raisedByPhone must match the phone number on your SecureShip account.'
                });
            }
        }

        const result = await DisputeProvider.openDispute(
            parsed.data.dealReference,
            normalizePhone(parsed.data.raisedByPhone),
            parsed.data.reason,
            parsed.data.evidenceMediaId
        );

        return res.status(201).json({
            status: 'OK',
            message: 'Dispute opened and funds frozen.',
            data: result
        });
    } catch (error: any) {
        return res.status(400).json({ status: 'ERROR', message: error.message });
    }
}

export async function submitDisputeEvidence(req: Request, res: Response) {
    const reference = String(req.params.reference);
    const parsed = submitEvidenceSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Validation failed', errors: parsed.error.issues });
    }

    try {
        const deal = await prisma.escrowDeal.findUnique({
            where: { reference },
            include: { dispute: true }
        });
        if (!deal) {
            return res.status(404).json({ status: 'ERROR', message: 'Escrow deal not found.' });
        }

        const role = getDealParticipantRole(deal, req.user);
        if (!role) {
            return res.status(403).json({ status: 'ERROR', message: 'You do not have access to this deal.' });
        }
        if (!deal.dispute) {
            return res.status(400).json({ status: 'ERROR', message: 'No dispute is open on this deal.' });
        }
        if (['RESOLVED_REFUND', 'RESOLVED_PAYOUT'].includes(deal.dispute.status)) {
            return res.status(400).json({ status: 'ERROR', message: 'This dispute has already been resolved.' });
        }

        const evidence = await prisma.$transaction(async (tx) => {
            const created = await tx.disputeEvidence.create({
                data: {
                    disputeId: deal.dispute!.id,
                    authorId: req.user?.id,
                    authorRole: role,
                    note: parsed.data.note,
                    mediaType: parsed.data.mediaType || 'photo'
                }
            });

            if (deal.dispute!.status === 'OPEN') {
                await tx.dispute.update({
                    where: { id: deal.dispute!.id },
                    data: { status: 'EVIDENCE_SUBMITTED' }
                });
            }

            return created;
        });

        return res.status(201).json({
            status: 'OK',
            message: 'Evidence added to dispute file.',
            data: evidence
        });
    } catch (error: any) {
        return res.status(500).json({ status: 'ERROR', message: error.message || 'Failed to submit dispute evidence.' });
    }
}

export async function resolveDispute(req: Request, res: Response) {
    const id = String(req.params.id);
    const parsed = resolveDisputeSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Validation failed', errors: parsed.error.issues });
    }

    try {
        const dispute = await prisma.dispute.findUnique({ where: { id }, include: { deal: true } });
        if (!dispute) throw new Error('Dispute not found.');
        if (['RESOLVED_REFUND', 'RESOLVED_PAYOUT'].includes(dispute.status)) {
            throw new Error('This dispute has already been resolved.');
        }
        if (!['DISPUTED', 'SETTLED_LOCKED', 'DISPATCHED'].includes(dispute.deal.status)) {
            throw new Error(`Cannot resolve this dispute while the deal is ${dispute.deal.status}.`);
        }

        // The dispute decision authorizes the money movement; the deal only
        // becomes RELEASED / REFUNDED after the processor confirms it.
        let moneyAction: { type: 'PAYOUT' | 'REFUND'; status: string; amount?: number; receiptNumber?: string | null };
        if (parsed.data.outcome === 'RESOLVED_PAYOUT') {
            const release = await EscrowProvider.releaseForDispute(
                dispute.deal.id,
                parsed.data.resolutionNotes
            );
            if (!release) throw new Error('The deal is not in a releasable state.');
            moneyAction = {
                type: 'PAYOUT',
                status: release.payout.status,
                amount: release.sellerPayoutAmount,
                receiptNumber: release.receiptNumber
            };
        } else {
            const refund = await EscrowProvider.requestRefund(dispute.deal.reference, {
                reason: parsed.data.resolutionNotes,
                channel: 'DISPUTE',
                allowedStatuses: ['DISPUTED', 'SETTLED_LOCKED', 'DISPATCHED']
            });
            moneyAction = {
                type: 'REFUND',
                status: refund.refund.status,
                amount: refund.refundAmount
            };
        }

        const inFlight = ['PENDING', 'PROCESSING'].includes(moneyAction.status);
        const needsReview = ['FAILED', 'BLOCKED', 'UNKNOWN'].includes(moneyAction.status);
        const resolutionNotes = inFlight
            ? `${parsed.data.resolutionNotes} (Money movement: ${moneyAction.type.toLowerCase()} ${moneyAction.status.toLowerCase()}; awaiting processor confirmation.)`
            : needsReview
            ? `${parsed.data.resolutionNotes} (Money movement: ${moneyAction.type.toLowerCase()} ${moneyAction.status.toLowerCase()}; manual review required before retrying.)`
            : parsed.data.resolutionNotes;

        const updatedDispute = await prisma.dispute.update({
            where: { id },
            data: {
                status: parsed.data.outcome,
                resolutionNotes,
                resolvedAt: new Date()
            }
        });

        const updatedDeal = await prisma.escrowDeal.findUnique({ where: { id: dispute.dealId } });

        // If buyer proved fraud on a paid EscrowDeal (RESOLVED_REFUND), record a VERIFIED report
        if (parsed.data.outcome === 'RESOLVED_REFUND') {
            await ForensicsProvider.submitAntiSpamReport(
                'PHONE',
                dispute.deal.sellerPhone,
                dispute.deal.buyerPhone,
                `Verified dispute refund (${dispute.deal.orderTag}): ${parsed.data.resolutionNotes}`,
                dispute.deal.id
            ).catch(() => null);
        }

        return res.status(200).json({
            status: 'OK',
            message: inFlight
                ? `Dispute resolved. ${moneyAction.type === 'REFUND' ? 'Refund' : 'Payout'} is ${moneyAction.status.toLowerCase()} with the payment processor.`
                : needsReview
                ? `Dispute resolved, but the ${moneyAction.type.toLowerCase()} did not complete and needs manual review.`
                : 'Dispute resolved and money movement confirmed.',
            data: { dispute: updatedDispute, deal: updatedDeal, moneyAction }
        });
    } catch (error: any) {
        return res.status(400).json({ status: 'ERROR', message: error.message });
    }
}

export async function listDisputes(req: Request, res: Response) {
    const limit = Math.min(Number(req.query.limit) || 20, 100);
    const userId = req.user?.isStaff ? undefined : req.user?.id;

    const accountPhones = [req.user?.phone, req.user?.whatsappId].filter(Boolean) as string[];
    const variants = Array.from(new Set(accountPhones.flatMap((phone) => phoneVariants(phone))));

    const where = userId
        ? {
              deal: {
                  OR: [
                      { buyerId: userId },
                      { sellerId: userId },
                      ...(variants.length
                          ? [{ buyerPhone: { in: variants } }, { sellerPhone: { in: variants } }]
                          : [])
                  ]
              }
          }
        : {};

    const records = await prisma.dispute.findMany({
        take: limit,
        where,
        orderBy: { createdAt: 'desc' },
        include: {
            deal: true,
            evidence: { orderBy: { createdAt: 'asc' } }
        }
    });
    return res.status(200).json({ status: 'OK', data: records });
}
