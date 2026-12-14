import crypto from 'crypto';
import prisma from '@/lib/prisma';

export class DisputeProvider {
    static hashReturnPin(pin: string, dealId: string): string {
        return crypto.createHash('sha256').update(`RETURN:${dealId}:${pin}`).digest('hex');
    }

    static hashRiderCode(code: string, dealId: string): string {
        return crypto.createHash('sha256').update(`RIDER:${dealId}:${code}`).digest('hex');
    }

    static getAutoReleaseHours(category: string, itemAmount: number): number {
        if (category === 'FOOD') return 2;
        if (category === 'HOSTEL') return 6;
        if (itemAmount >= 500_000) return 72; // High-value vehicles / electronics
        return 48; // Standard inter-city / gadget delivery
    }

    /**
     * Mark deal dispatched, set auto-release timer, and generate 4-digit Rider Delivery Code
     */
    static async markDispatched(dealReference: string, riderPhone?: string) {
        const deal = await prisma.escrowDeal.findUnique({ where: { reference: dealReference } });
        if (!deal) throw new Error('Escrow deal not found.');
        if (deal.status !== 'SETTLED_LOCKED') {
            throw new Error(`Deal must be SETTLED_LOCKED before dispatch (current: ${deal.status}).`);
        }

        const windowHours = this.getAutoReleaseHours(deal.category, Number(deal.itemAmount));
        const autoReleaseAt = new Date(Date.now() + windowHours * 60 * 60 * 1000);
        const riderDeliveryCode = String(crypto.randomInt(1000, 9999));

        const updated = await prisma.escrowDeal.update({
            where: { id: deal.id },
            data: {
                status: 'DISPATCHED',
                dispatchedAt: new Date(),
                autoReleaseAt,
                riderDeliveryCodeHash: this.hashRiderCode(riderDeliveryCode, deal.id),
                metadata: {
                    ...(typeof deal.metadata === 'object' && deal.metadata !== null ? deal.metadata : {}),
                    riderPhone
                }
            }
        });

        return { deal: updated, riderDeliveryCode, windowHours };
    }

    /**
     * Layer 2 (3rd-Party Delivery Proof): Rider/courier enters 4-digit delivery code on drop-off
     */
    static async confirmRiderDeliveryCode(orderTagOrRef: string, code: string) {
        const cleanTag = orderTagOrRef.trim().toUpperCase();
        const deal = await prisma.escrowDeal.findFirst({
            where: {
                OR: [{ reference: orderTagOrRef.trim() }, { orderTag: cleanTag.startsWith('#') ? cleanTag : `#${cleanTag}` }]
            }
        });

        if (!deal) throw new Error('Order not found.');
        if (deal.status !== 'DISPATCHED') {
            throw new Error(`Order is in ${deal.status} state.`);
        }
        if (!deal.riderDeliveryCodeHash || deal.riderDeliveryCodeHash !== this.hashRiderCode(code, deal.id)) {
            throw new Error('Invalid 4-digit Rider Delivery Code.');
        }

        const inspectionDeadline = new Date(Date.now() + 48 * 60 * 60 * 1000);
        return prisma.escrowDeal.update({
            where: { id: deal.id },
            data: {
                riderDeliveredAt: new Date(),
                autoReleaseAt: inspectionDeadline
            }
        });
    }

    /**
     * Record rider arrival at delivery location (starts 2h buyer-ghosting countdown)
     */
    static async recordRiderArrival(dealReference: string) {
        const deal = await prisma.escrowDeal.findUnique({ where: { reference: dealReference } });
        if (!deal) throw new Error('Escrow deal not found.');
        if (deal.status !== 'DISPATCHED') {
            throw new Error('Deal must be DISPATCHED before recording rider arrival.');
        }

        const inspectionDeadline = new Date(Date.now() + 48 * 60 * 60 * 1000);
        return prisma.escrowDeal.update({
            where: { id: deal.id },
            data: {
                riderArrivedAt: new Date(),
                autoReleaseAt: inspectionDeadline
            }
        });
    }

    /**
     * Layer 3: Freeze funds in DISPUTED state — buyer must submit photo/video proof within 24 hours
     */
    static async openDispute(dealReference: string, raisedByPhone: string, reason: string, evidenceMediaId?: string) {
        const returnPin = String(crypto.randomInt(1000, 9999));
        const proofDeadline = new Date(Date.now() + 24 * 60 * 60 * 1000);

        return prisma.$transaction(async (tx) => {
            const deal = await tx.escrowDeal.findUnique({ where: { reference: dealReference } });
            if (!deal) throw new Error('Escrow deal not found.');
            if (!['SETTLED_LOCKED', 'DISPATCHED'].includes(deal.status)) {
                throw new Error(`Cannot dispute deal in state ${deal.status}.`);
            }

            const updatedDeal = await tx.escrowDeal.update({
                where: { id: deal.id },
                data: {
                    status: 'DISPUTED',
                    disputeProofDeadline: evidenceMediaId ? null : proofDeadline
                }
            });

            const dispute = await tx.dispute.create({
                data: {
                    dealId: deal.id,
                    raisedByPhone,
                    reason,
                    evidenceMediaId,
                    evidenceHash: evidenceMediaId
                        ? crypto.createHash('sha256').update(evidenceMediaId).digest('hex')
                        : null,
                    returnPinHash: this.hashReturnPin(returnPin, deal.id),
                    status: evidenceMediaId ? 'EVIDENCE_SUBMITTED' : 'OPEN'
                }
            });

            return { deal: updatedDeal, dispute, returnPin, proofDeadline };
        }, { timeout: 15000 });
    }

    /**
     * Attach photo/video proof to an OPEN dispute within the 24-hour proof window
     */
    static async submitDisputeProof(dealId: string, evidenceHash: string) {
        return prisma.$transaction(async (tx) => {
            await tx.escrowDeal.update({
                where: { id: dealId },
                data: { disputeProofDeadline: null }
            });
            return tx.dispute.update({
                where: { dealId },
                data: {
                    evidenceHash,
                    status: 'EVIDENCE_SUBMITTED'
                }
            });
        });
    }
}
