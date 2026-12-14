import crypto from 'crypto';
import prisma from '@/lib/prisma';
import { generateRef } from '@/lib/crypto';
import { PaymentProvider } from '@/services/paymentProvider';

export interface ParsedDealIntent {
    itemTitle: string;
    sellerPhone: string;
    amount: number;
    category: 'FOOD' | 'GADGET' | 'HOSTEL' | 'AGRO' | 'GENERAL';
}

export class EscrowProvider {
    /**
     * Hybrid Fee Floor (Page 49):
     * - Deals < 5,000 NGN: flat 100 NGN minimum fee so gateway fees never eat margin
     * - Deals >= 5,000 NGN: 2.0% capped at 2,500 NGN
     */
    static calculatePlatformFee(itemAmount: number): number {
        if (itemAmount < 5000) return 100;
        const pct = Math.round(itemAmount * 0.02);
        return Math.min(pct, 2500);
    }

    static inferCategory(text: string): 'FOOD' | 'GADGET' | 'HOSTEL' | 'AGRO' | 'GENERAL' {
        const lower = text.toLowerCase();
        if (/(jollof|rice|food|plate|shawarma|burger|chicken|suya|soup)/.test(lower)) return 'FOOD';
        if (/(iphone|laptop|screen|charger|macbook|samsung|airpods|phone|hp|dell)/.test(lower)) return 'GADGET';
        if (/(hostel|room|lodge|apartment|rent|inspection|bed)/.test(lower)) return 'HOSTEL';
        if (/(maize|beans|rice bag|fertilizer|seed|grain|agro|fish|yam)/.test(lower)) return 'AGRO';
        return 'GENERAL';
    }

    /**
     * Parse plain English / Pidgin deal messages, e.g.:
     * "Buying HP EliteBook charger from 08031234567 for 18500"
     */
    static parseNaturalLanguageDeal(message: string): ParsedDealIntent | null {
        const phoneMatch = message.match(/(?:\+?234|0)[789][01]\d{8}/);
        const amountMatch = message.match(/(?:for|₦|ngn|naira)?\s*([\d,]{3,10})(?:\s*(?:naira|ngn))?/i);

        if (!phoneMatch || !amountMatch) return null;

        const sellerPhone = phoneMatch[0].replace(/^\+/, '');
        const amount = Number(amountMatch[1].replace(/,/g, ''));
        if (!Number.isFinite(amount) || amount < 500) return null;

        const cleanedItem = message
            .replace(phoneMatch[0], '')
            .replace(amountMatch[0], '')
            .replace(/\b(buying|buy|pay|paying|from|for|to|send|escrow)\b/gi, '')
            .replace(/\s+/g, ' ')
            .trim();

        const itemTitle = cleanedItem.length >= 2 ? cleanedItem.slice(0, 100) : 'Social Commerce Item';
        return {
            itemTitle,
            sellerPhone,
            amount,
            category: this.inferCategory(itemTitle)
        };
    }

    static generateOrderTag(): string {
        const num = crypto.randomInt(100, 9999);
        return `#SS-${num}`;
    }

    static generateReleasePin(): string {
        return String(crypto.randomInt(1000, 9999));
    }

    static hashPin(pin: string, dealReference: string): string {
        return crypto.createHash('sha256').update(`${dealReference}:${pin}`).digest('hex');
    }

    static createPersonalPin(pin: string): { hash: string; salt: string } {
        const salt = crypto.randomBytes(16).toString('hex');
        return { hash: this.hashPersonalPin(pin, salt), salt };
    }

    static hashPersonalPin(pin: string, salt: string): string {
        return crypto.pbkdf2Sync(pin, salt, 120_000, 32, 'sha256').toString('hex');
    }

    static verifyPersonalPin(pin: string, salt: string, expectedHash: string): boolean {
        const actual = Buffer.from(this.hashPersonalPin(pin, salt), 'hex');
        const expected = Buffer.from(expectedHash, 'hex');
        return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
    }

    static validatePersonalPin(pin: string): string | null {
        if (!/^\d{4}$/.test(pin)) return 'Enter exactly 4 digits.';
        if (/^(\d)\1{3}$/.test(pin)) return 'Repeated digits are not allowed.';
        if (/^(0123|1234|4321|3210|1111|2222|3333|4444|5555|6666|7777|8888|9999)$/.test(pin)) {
            return 'That PIN is too easy to guess.';
        }
        return null;
    }

    /**
     * Generate single-use virtual account & transition deal to PENDING_FUNDING
     */
    static async provisionVirtualAccount(dealId: string) {
        const deal = await prisma.escrowDeal.findUnique({ where: { id: dealId } });
        if (!deal) throw new Error('Deal not found');

        const va = await PaymentProvider.createVirtualAccount(
            deal.reference,
            Number(deal.totalAmount),
            deal.buyerPhone,
            deal.itemTitle
        );

        return prisma.escrowDeal.update({
            where: { id: deal.id },
            data: {
                status: 'PENDING_FUNDING',
                paymentProvider: va.provider,
                virtualAccountNo: va.accountNumber,
                virtualBankName: va.bankName,
                externalReference: va.externalReference,
                fundingExpiresAt: va.expiresAt
            }
        });
    }

    /**
     * Release escrowed funds upon 4-digit PIN verification with PostgreSQL row lock (SELECT ... FOR UPDATE)
     */
    static async releaseWithPin(dealReference: string, pin: string) {
        const result = await prisma.$transaction(async (tx) => {
            const rows = await tx.$queryRaw<Array<{ id: string }>>`
                SELECT id FROM "EscrowDeal" WHERE reference = ${dealReference} FOR UPDATE
            `;
            if (!rows.length) {
                throw new Error('Escrow deal not found.');
            }

            const deal = await tx.escrowDeal.findUnique({ where: { id: rows[0].id } });
            if (!deal) throw new Error('Escrow deal not found.');

            if (!['SETTLED_LOCKED', 'DISPATCHED'].includes(deal.status)) {
                throw new Error(`Cannot release deal in state ${deal.status}`);
            }

            const dealPinHash = this.hashPin(pin, deal.reference);
            const buyer = await tx.user.findFirst({
                where: {
                    OR: [{ phone: deal.buyerPhone }, { whatsappId: deal.buyerPhone }]
                },
                select: { releasePinHash: true, releasePinSalt: true }
            });
            const personalPinValid = Boolean(
                buyer?.releasePinHash &&
                buyer.releasePinSalt &&
                this.verifyPersonalPin(pin, buyer.releasePinSalt, buyer.releasePinHash)
            );

            if (!deal.releasePinHash || !(deal.releasePinHash === dealPinHash || personalPinValid)) {
                throw new Error('Invalid 4-digit release PIN.');
            }

            const sellerPayoutAmount = Number(deal.itemAmount) + Number(deal.deliveryFee);
            const platformFeeAmount = Number(deal.platformFee);
            const receiptNumber = `NRS-${generateRef('INV').slice(0, 18).toUpperCase()}`;

            const updated = await tx.escrowDeal.update({
                where: { id: deal.id },
                data: {
                    status: 'RELEASED',
                    releasedAt: new Date()
                }
            });

            // Double-entry ledger separation: Escrow Principal vs. Platform Fee Revenue
            await tx.ledgerEntry.createMany({
                data: [
                    {
                        dealId: deal.id,
                        type: 'SELLER_PAYOUT',
                        direction: 'DEBIT',
                        amount: sellerPayoutAmount,
                        description: `Seller payout for ${deal.orderTag} (${deal.itemTitle})`
                    },
                    {
                        dealId: deal.id,
                        type: 'PLATFORM_FEE',
                        direction: 'CREDIT',
                        amount: platformFeeAmount,
                        receiptNumber,
                        description: `SecureShip escrow service fee for ${deal.orderTag}`
                    }
                ]
            });

            if (deal.sellerId) {
                await tx.vendorProfile.updateMany({
                    where: { userId: deal.sellerId },
                    data: { completedDeals: { increment: 1 } }
                });
            }

            return { updated, sellerPayoutAmount, receiptNumber };
        }, { timeout: 15000 });

        // Trigger out-of-transaction payout via licensed payment processor
        const vendor = await prisma.vendorProfile.findUnique({
            where: { phone: result.updated.sellerPhone }
        });

        const payout = await PaymentProvider.disbursePayout(
            vendor?.transferRecipientCode || `FALLBACK_${result.updated.sellerPhone}`,
            result.sellerPayoutAmount,
            `PAY-${result.updated.reference}`,
            `SecureShip Payout ${result.updated.orderTag}`
        );

        return {
            deal: result.updated,
            receiptNumber: result.receiptNumber,
            payout
        };
    }

    static async cancelUnshippedDeal(dealReference: string, reason: string) {
        const result = await prisma.$transaction(async (tx) => {
            const rows = await tx.$queryRaw<Array<{ id: string }>>`
                SELECT id FROM "EscrowDeal" WHERE reference = ${dealReference} FOR UPDATE
            `;
            if (!rows.length) throw new Error('Escrow deal not found.');

            const deal = await tx.escrowDeal.findUnique({ where: { id: rows[0].id } });
            if (!deal) throw new Error('Escrow deal not found.');
            if (deal.status !== 'SETTLED_LOCKED') {
                throw new Error(`Cannot refund deal in state ${deal.status}.`);
            }

            const refundAmount = Number(deal.itemAmount) + Number(deal.deliveryFee);
            const updated = await tx.escrowDeal.update({
                where: { id: deal.id },
                data: {
                    status: 'REFUNDED',
                    metadata: {
                        ...(typeof deal.metadata === 'object' && deal.metadata !== null ? deal.metadata : {}),
                        refundStatus: 'INITIATED',
                        refundReason: reason,
                        refundInitiatedAt: new Date().toISOString()
                    }
                }
            });

            await tx.ledgerEntry.create({
                data: {
                    dealId: deal.id,
                    type: 'BUYER_REFUND',
                    direction: 'DEBIT',
                    amount: refundAmount,
                    description: `Buyer refund initiated for ${deal.orderTag}: ${reason}`
                }
            });

            return { deal: updated, refundAmount };
        }, { timeout: 15000 });

        return result;
    }

    /**
     * Auto-release escrowed funds to seller when:
     * 1. Auto-release timer expires (silence = approval), OR
     * 2. Buyer opened a dispute but failed to submit photo/video proof within 24 hours.
     */
    static async autoReleaseToSeller(dealId: string, reason: string) {
        const result = await prisma.$transaction(async (tx) => {
            const rows = await tx.$queryRaw<Array<{ id: string }>>`
                SELECT id FROM "EscrowDeal" WHERE id = ${dealId} FOR UPDATE
            `;
            if (!rows.length) return null;

            const deal = await tx.escrowDeal.findUnique({ where: { id: dealId } });
            if (!deal || !['DISPATCHED', 'DISPUTED', 'SETTLED_LOCKED'].includes(deal.status)) {
                return null;
            }

            const sellerPayoutAmount = Number(deal.itemAmount) + Number(deal.deliveryFee);
            const platformFeeAmount = Number(deal.platformFee);
            const receiptNumber = `NRS-${generateRef('INV').slice(0, 18).toUpperCase()}`;

            const updated = await tx.escrowDeal.update({
                where: { id: deal.id },
                data: {
                    status: 'RELEASED',
                    releasedAt: new Date(),
                    disputeProofDeadline: null
                }
            });

            await tx.ledgerEntry.createMany({
                data: [
                    {
                        dealId: deal.id,
                        type: 'SELLER_PAYOUT',
                        direction: 'DEBIT',
                        amount: sellerPayoutAmount,
                        description: `Auto-release (${reason}) for ${deal.orderTag}`
                    },
                    {
                        dealId: deal.id,
                        type: 'PLATFORM_FEE',
                        direction: 'CREDIT',
                        amount: platformFeeAmount,
                        receiptNumber,
                        description: `SecureShip escrow service fee for ${deal.orderTag}`
                    }
                ]
            });

            if (deal.sellerId) {
                await tx.vendorProfile.updateMany({
                    where: { userId: deal.sellerId },
                    data: { completedDeals: { increment: 1 } }
                });
            }

            return { updated, sellerPayoutAmount, receiptNumber };
        }, { timeout: 15000 });

        if (!result) return null;

        const vendor = await prisma.vendorProfile.findUnique({
            where: { phone: result.updated.sellerPhone }
        });

        await PaymentProvider.disbursePayout(
            vendor?.transferRecipientCode || `FLW:${vendor?.bankCode}:${vendor?.accountNumber}`,
            result.sellerPayoutAmount,
            `AUTO-${result.updated.reference}`,
            `SecureShip Auto-Release ${result.updated.orderTag}`
        ).catch((err) => console.error('[AutoRelease Payout Error]:', err.message));

        return result;
    }
}
