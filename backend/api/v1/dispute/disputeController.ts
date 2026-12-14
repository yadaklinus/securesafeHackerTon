import { Request, Response } from 'express';
import { z } from 'zod';
import prisma from '@/lib/prisma';
import { DisputeProvider } from '@/services/disputeProvider';
import { ForensicsProvider } from '@/services/forensicsProvider';

export const dispatchSchema = z.object({
    riderPhone: z.string().min(10).max(20).optional()
});

export const raiseDisputeSchema = z.object({
    dealReference: z.string().min(5),
    raisedByPhone: z.string().min(10).max(20),
    reason: z.string().min(5).max(500),
    evidenceMediaId: z.string().optional()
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
        const result = await DisputeProvider.markDispatched(reference, parsed.data.riderPhone);
        return res.status(200).json({ status: 'OK', message: 'Deal marked as dispatched.', data: result });
    } catch (error: any) {
        return res.status(400).json({ status: 'ERROR', message: error.message });
    }
}

export async function markRiderArrived(req: Request, res: Response) {
    const reference = String(req.params.reference);
    try {
        const deal = await DisputeProvider.recordRiderArrival(reference);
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
        const result = await DisputeProvider.openDispute(
            parsed.data.dealReference,
            parsed.data.raisedByPhone,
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

export async function resolveDispute(req: Request, res: Response) {
    const id = String(req.params.id);
    const parsed = resolveDisputeSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Validation failed', errors: parsed.error.issues });
    }

    try {
        const result = await prisma.$transaction(async (tx) => {
            const dispute = await tx.dispute.findUnique({ where: { id }, include: { deal: true } });
            if (!dispute) throw new Error('Dispute not found.');

            const nextDealStatus = parsed.data.outcome === 'RESOLVED_REFUND' ? 'REFUNDED' : 'RELEASED';
            await tx.escrowDeal.update({
                where: { id: dispute.dealId },
                data: { status: nextDealStatus, disputeProofDeadline: null }
            });

            const updatedDispute = await tx.dispute.update({
                where: { id },
                data: {
                    status: parsed.data.outcome,
                    resolutionNotes: parsed.data.resolutionNotes,
                    resolvedAt: new Date()
                }
            });

            return { updatedDispute, deal: dispute.deal };
        });

        // If buyer proved fraud on a paid EscrowDeal (RESOLVED_REFUND), record a VERIFIED report
        if (parsed.data.outcome === 'RESOLVED_REFUND') {
            await ForensicsProvider.submitAntiSpamReport(
                'PHONE',
                result.deal.sellerPhone,
                result.deal.buyerPhone,
                `Verified dispute refund (${result.deal.orderTag}): ${parsed.data.resolutionNotes}`,
                result.deal.id
            ).catch(() => null);
        }

        return res.status(200).json({ status: 'OK', message: 'Dispute resolved.', data: result.updatedDispute });
    } catch (error: any) {
        return res.status(400).json({ status: 'ERROR', message: error.message });
    }
}

export async function listDisputes(req: Request, res: Response) {
    const limit = Math.min(Number(req.query.limit) || 20, 100);
    const records = await prisma.dispute.findMany({
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: { deal: true }
    });
    return res.status(200).json({ status: 'OK', data: records });
}
