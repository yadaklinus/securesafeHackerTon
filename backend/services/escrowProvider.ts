import crypto from 'crypto';
import prisma from '@/lib/prisma';
import { generateRef } from '@/lib/crypto';
import { phoneVariants } from '@/lib/magicLink';
import {
    PaymentProvider,
    PaymentGatewayName,
    PayoutResult,
    RefundResult,
    TransferVerification
} from '@/services/paymentProvider';

export interface ParsedDealIntent {
    itemTitle: string;
    sellerPhone: string;
    amount: number;
    category: 'FOOD' | 'GADGET' | 'HOSTEL' | 'AGRO' | 'GENERAL';
}

type EscrowDealRecord = NonNullable<Awaited<ReturnType<typeof prisma.escrowDeal.findUnique>>>;

export type PayoutOutcomeStatus =
    | 'SUCCESS'
    | 'PENDING'
    | 'PROCESSING'
    | 'FAILED'
    | 'BLOCKED'
    | 'NOT_STARTED'
    | 'UNKNOWN';

export interface PayoutOutcome {
    status: PayoutOutcomeStatus;
    deal?: EscrowDealRecord;
    providerStatus?: string | null;
    providerReference?: string | null;
    receiptNumber?: string | null;
    message?: string;
}

export interface ReleaseOutcome {
    deal: EscrowDealRecord;
    sellerPayoutAmount: number;
    receiptNumber: string | null;
    payout: PayoutOutcome;
    alreadyReleased?: boolean;
    alreadyPending?: boolean;
}

export interface RefundOutcome {
    status: 'SUCCESS' | 'PENDING' | 'FAILED' | 'UNKNOWN';
    deal?: EscrowDealRecord;
    providerStatus?: string | null;
    providerReference?: string | null;
    message?: string;
}

export class EscrowActionError extends Error {
    code: string;
    constructor(message: string, code = 'ESCROW_ERROR') {
        super(message);
        this.name = 'EscrowActionError';
        this.code = code;
    }
}

const MAX_PIN_ATTEMPTS = 5;
const PIN_LOCK_MINUTES = 15;
const MAX_PAYOUT_ATTEMPTS = 5;
const MAX_REFUND_ATTEMPTS = 5;
const PAYOUT_VERIFY_DELAY_MS = 2 * 60 * 1000;
const PAYOUT_RETRY_DELAY_MS = 5 * 60 * 1000;
const REFUND_VERIFY_DELAY_MS = 10 * 60 * 1000;
const REFUND_RETRY_DELAY_MS = 15 * 60 * 1000;
const REFUND_CLAIM_STALE_MS = 10 * 60 * 1000;

function isHexEqual(a?: string | null, b?: string | null): boolean {
    if (!a || !b) return false;
    try {
        const bufA = Buffer.from(a, 'hex');
        const bufB = Buffer.from(b, 'hex');
        return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
    } catch {
        return false;
    }
}

function metadataObject(value: unknown): Record<string, any> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? (value as Record<string, any>)
        : {};
}

function asMoney(value: unknown): number {
    const amount = Number(value);
    return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0;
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
     * Buyer-authorized release. This only AUTHORIZES the payout; the deal is
     * marked RELEASED later, after Flutterwave confirms the transfer settled.
     */
    static async releaseWithPin(
        dealReference: string,
        pin: string,
        channel: 'WEB' | 'WHATSAPP' = 'WEB'
    ): Promise<ReleaseOutcome> {
        const outcome = await prisma.$transaction(
            async (tx) => {
                const rows = await tx.$queryRaw<Array<{ id: string }>>`
                    SELECT id FROM "EscrowDeal" WHERE reference = ${dealReference} FOR UPDATE
                `;
                if (!rows.length) {
                    throw new EscrowActionError('Escrow deal not found.', 'NOT_FOUND');
                }

                const deal = await tx.escrowDeal.findUnique({ where: { id: rows[0].id } });
                if (!deal) throw new EscrowActionError('Escrow deal not found.', 'NOT_FOUND');

                // Idempotent responses for double-clicks and provider retries.
                if (deal.status === 'RELEASED') {
                    return { type: 'already_released' as const, deal };
                }
                if (deal.status === 'RELEASE_PENDING') {
                    return { type: 'already_pending' as const, deal };
                }
                if (!['SETTLED_LOCKED', 'DISPATCHED'].includes(deal.status)) {
                    return {
                        type: 'state_error' as const,
                        deal,
                        message: `Cannot release deal in state ${deal.status}`
                    };
                }

                const now = new Date();
                if (deal.releasePinLockedUntil && deal.releasePinLockedUntil.getTime() > now.getTime()) {
                    return {
                        type: 'pin_locked' as const,
                        deal,
                        message: 'Too many incorrect PIN attempts. Try again in a few minutes.'
                    };
                }

                const buyer = await tx.user.findFirst({
                    where: {
                        OR: [
                            { phone: { in: phoneVariants(deal.buyerPhone) } },
                            { whatsappId: { in: phoneVariants(deal.buyerPhone) } }
                        ]
                    },
                    select: { releasePinHash: true, releasePinSalt: true }
                });

                const dealPinValid = isHexEqual(deal.releasePinHash, this.hashPin(pin, deal.reference));
                const personalPinValid = Boolean(
                    buyer?.releasePinHash &&
                    buyer.releasePinSalt &&
                    this.verifyPersonalPin(pin, buyer.releasePinSalt, buyer.releasePinHash)
                );

                if (!dealPinValid && !personalPinValid) {
                    const attempts = deal.releasePinAttempts + 1;
                    const locked = attempts >= MAX_PIN_ATTEMPTS;
                    await tx.escrowDeal.update({
                        where: { id: deal.id },
                        data: {
                            releasePinAttempts: locked ? 0 : attempts,
                            releasePinLockedUntil: locked
                                ? new Date(now.getTime() + PIN_LOCK_MINUTES * 60 * 1000)
                                : null
                        }
                    });
                    return {
                        type: 'invalid_pin' as const,
                        deal,
                        locked,
                        attemptsRemaining: Math.max(MAX_PIN_ATTEMPTS - attempts, 0),
                        message: locked
                            ? `Too many incorrect PIN attempts. Try again in ${PIN_LOCK_MINUTES} minutes.`
                            : `Invalid 4-digit release PIN. ${Math.max(MAX_PIN_ATTEMPTS - attempts, 0)} attempt(s) left.`
                    };
                }

                const sellerPayoutAmount = asMoney(deal.itemAmount) + asMoney(deal.deliveryFee);
                const receiptNumber =
                    deal.payoutReceiptNumber ||
                    `NRS-${generateRef('INV').slice(0, 18).toUpperCase()}`;
                const payoutReference = deal.payoutReference || `PAY-${deal.reference}`;

                const updated = await tx.escrowDeal.update({
                    where: { id: deal.id },
                    data: {
                        status: 'RELEASE_PENDING',
                        releaseAuthorizedAt: now,
                        releaseChannel: channel,
                        releasePinAttempts: 0,
                        releasePinLockedUntil: null,
                        payoutStatus: 'PENDING',
                        payoutReference,
                        payoutAmount: sellerPayoutAmount,
                        payoutReceiptNumber: receiptNumber,
                        payoutLastError: null
                    }
                });

                return {
                    type: 'authorized' as const,
                    deal: updated,
                    sellerPayoutAmount,
                    receiptNumber
                };
            },
            { timeout: 15000 }
        );

        if (outcome.type === 'already_released') {
            return {
                deal: outcome.deal,
                sellerPayoutAmount: asMoney(outcome.deal.itemAmount) + asMoney(outcome.deal.deliveryFee),
                receiptNumber: outcome.deal.payoutReceiptNumber,
                payout: {
                    status: 'SUCCESS',
                    deal: outcome.deal,
                    receiptNumber: outcome.deal.payoutReceiptNumber,
                    providerStatus: outcome.deal.payoutProviderStatus
                },
                alreadyReleased: true
            };
        }

        if (outcome.type === 'already_pending') {
            const payout = await this.processPayout(outcome.deal.id);
            return {
                deal: payout.deal || outcome.deal,
                sellerPayoutAmount: asMoney(outcome.deal.itemAmount) + asMoney(outcome.deal.deliveryFee),
                receiptNumber: outcome.deal.payoutReceiptNumber,
                payout,
                alreadyPending: true
            };
        }

        if (outcome.type === 'state_error') {
            throw new EscrowActionError(outcome.message, 'INVALID_STATE');
        }
        if (outcome.type === 'pin_locked') {
            throw new EscrowActionError(outcome.message, 'PIN_LOCKED');
        }
        if (outcome.type === 'invalid_pin') {
            throw new EscrowActionError(outcome.message, outcome.locked ? 'PIN_LOCKED' : 'INVALID_PIN');
        }

        const payout = await this.processPayout(outcome.deal.id);
        return {
            deal: payout.deal || outcome.deal,
            sellerPayoutAmount: outcome.sellerPayoutAmount,
            receiptNumber: outcome.receiptNumber,
            payout
        };
    }

    /**
     * Internal authorization used by the auto-release timer and by an admin
     * dispute resolution. No PIN is accepted here because the system, not the
     * buyer's secret, approved the release.
     */
    private static async authorizeRelease(
        dealId: string,
        channel: 'AUTO' | 'DISPUTE' | 'ADMIN',
        reason: string,
        allowedStatuses: string[]
    ): Promise<ReleaseOutcome | null> {
        const outcome = await prisma.$transaction(
            async (tx) => {
                const rows = await tx.$queryRaw<Array<{ id: string }>>`
                    SELECT id FROM "EscrowDeal" WHERE id = ${dealId} FOR UPDATE
                `;
                if (!rows.length) return null;

                const deal = await tx.escrowDeal.findUnique({ where: { id: dealId } });
                if (!deal) return null;

                if (deal.status === 'RELEASED') {
                    return { type: 'already_released' as const, deal };
                }
                if (deal.status === 'RELEASE_PENDING') {
                    return { type: 'already_pending' as const, deal };
                }
                if (!allowedStatuses.includes(deal.status)) return null;

                const now = new Date();
                const sellerPayoutAmount = asMoney(deal.itemAmount) + asMoney(deal.deliveryFee);
                const receiptNumber =
                    deal.payoutReceiptNumber ||
                    `NRS-${generateRef('INV').slice(0, 18).toUpperCase()}`;
                const payoutReference = deal.payoutReference || `PAY-${deal.reference}`;
                const metadata = metadataObject(deal.metadata);

                const updated = await tx.escrowDeal.update({
                    where: { id: deal.id },
                    data: {
                        status: 'RELEASE_PENDING',
                        releaseAuthorizedAt: now,
                        releaseChannel: channel,
                        releasePinAttempts: 0,
                        releasePinLockedUntil: null,
                        disputeProofDeadline: null,
                        payoutStatus: 'PENDING',
                        payoutReference,
                        payoutAmount: sellerPayoutAmount,
                        payoutReceiptNumber: receiptNumber,
                        payoutLastError: null,
                        metadata: { ...metadata, releaseReason: reason }
                    }
                });

                return {
                    type: 'authorized' as const,
                    deal: updated,
                    sellerPayoutAmount,
                    receiptNumber
                };
            },
            { timeout: 15000 }
        );

        if (!outcome) return null;

        if (outcome.type === 'already_released') {
            return {
                deal: outcome.deal,
                sellerPayoutAmount: asMoney(outcome.deal.itemAmount) + asMoney(outcome.deal.deliveryFee),
                receiptNumber: outcome.deal.payoutReceiptNumber,
                payout: { status: 'SUCCESS', deal: outcome.deal },
                alreadyReleased: true
            };
        }

        if (outcome.type === 'already_pending') {
            const payout = await this.processPayout(outcome.deal.id);
            return {
                deal: payout.deal || outcome.deal,
                sellerPayoutAmount: asMoney(outcome.deal.itemAmount) + asMoney(outcome.deal.deliveryFee),
                receiptNumber: outcome.deal.payoutReceiptNumber,
                payout,
                alreadyPending: true
            };
        }

        const payout = await this.processPayout(outcome.deal.id);
        return {
            deal: payout.deal || outcome.deal,
            sellerPayoutAmount: outcome.sellerPayoutAmount,
            receiptNumber: outcome.receiptNumber,
            payout
        };
    }

    /**
     * Send the vendor transfer after the buyer (or the system) authorized it.
     *
     * Safety rules:
     * - Only one worker can claim a payout attempt.
     * - A queued processor transfer stays PENDING until a webhook or API
     *   verification confirms SUCCESS/FAILED. A POST acknowledgement is never
     *   treated as final success.
     * - A lost response is verified by merchant reference before any retry, so
     *   the vendor cannot be paid twice.
     */
    static async processPayout(dealId: string, options: { force?: boolean } = {}): Promise<PayoutOutcome> {
        const deal = await prisma.escrowDeal.findUnique({ where: { id: dealId } });
        if (!deal) return { status: 'FAILED', message: 'Escrow deal not found.' };
        if (deal.status !== 'RELEASE_PENDING') {
            if (deal.status === 'RELEASED' && deal.payoutStatus === 'SUCCESS') {
                return {
                    status: 'SUCCESS',
                    deal,
                    receiptNumber: deal.payoutReceiptNumber,
                    providerStatus: deal.payoutProviderStatus,
                    providerReference: deal.payoutProviderId
                };
            }
            return { status: 'FAILED', deal, message: `Deal is not awaiting payout (${deal.status}).` };
        }
        if (deal.payoutStatus === 'SUCCESS') {
            return { status: 'SUCCESS', deal, receiptNumber: deal.payoutReceiptNumber };
        }

        const payoutReference = deal.payoutReference || `PAY-${deal.reference}`;

        // A previous attempt may have reached the processor even though the
        // response never reached us (timeout / dropped connection). Re-query
        // by our deterministic reference before issuing a second instruction.
        if (deal.payoutAttempts > 0 && deal.payoutStatus !== 'PROCESSING' && !options.force) {
            try {
                const existing = await PaymentProvider.verifyTransfer({ reference: payoutReference });
                if (existing.status !== 'UNKNOWN') {
                    const applied = await this.applyTransferStatus(deal.id, existing);
                    if (applied.status === 'SUCCESS' || applied.status === 'PENDING') {
                        return applied;
                    }
                }
            } catch (lookupError: any) {
                console.warn('[Payout Lookup Warning]:', lookupError?.message);
            }
        }

        // A transfer attempt already left this server. Never issue a second
        // instruction; reconcile the existing one by reference instead.
        if (deal.payoutStatus === 'PENDING' && deal.payoutAttempts > 0 && !options.force) {
            return {
                status: 'PENDING',
                deal,
                providerStatus: deal.payoutProviderStatus,
                providerReference: deal.payoutProviderId,
                message: 'Waiting for the payment processor to confirm the transfer.'
            };
        }
        if (deal.payoutStatus === 'PROCESSING' && !options.force) {
            return {
                status: 'PROCESSING',
                deal,
                providerStatus: deal.payoutProviderStatus,
                providerReference: deal.payoutProviderId,
                message: 'Transfer is in progress.'
            };
        }
        if (deal.payoutAttempts >= MAX_PAYOUT_ATTEMPTS) {
            return {
                status: 'BLOCKED',
                deal,
                message: deal.payoutLastError || 'Payout retry limit reached. Manual review required.'
            };
        }

        // Validate the vendor's payout account BEFORE claiming the attempt.
        const vendor = await prisma.vendorProfile.findUnique({ where: { phone: deal.sellerPhone } });
        const accountBank = vendor?.bankCode?.trim();
        const accountNumber = vendor?.accountNumber?.replace(/\D/g, '') || '';
        if (
            !vendor ||
            vendor.isBanned ||
            !accountBank ||
            accountNumber.length !== 10 ||
            !vendor.resolvedAccountName
        ) {
            const message = vendor?.isBanned
                ? 'Seller account is suspended; payout blocked.'
                : 'Seller payout bank account is missing or incomplete.';
            const blocked = await prisma.escrowDeal.update({
                where: { id: deal.id },
                data: {
                    payoutStatus: 'BLOCKED',
                    payoutLastError: message,
                    payoutLastAttemptAt: new Date()
                }
            });
            return { status: 'BLOCKED', deal: blocked, message };
        }

        const now = new Date();
        const claimed = await prisma.escrowDeal.updateMany({
            where: {
                id: deal.id,
                status: 'RELEASE_PENDING',
                OR: [
                    { payoutStatus: 'PENDING', payoutAttempts: 0 },
                    { payoutStatus: 'NOT_STARTED' },
                    { payoutStatus: 'FAILED' }
                ]
            },
            data: {
                payoutStatus: 'PROCESSING',
                payoutAttempts: { increment: 1 },
                payoutLastAttemptAt: now,
                payoutLastError: null
            }
        });

        if (claimed.count === 0) {
            const current = await prisma.escrowDeal.findUnique({ where: { id: deal.id } });
            return {
                status: current?.payoutStatus === 'SUCCESS' ? 'SUCCESS' : 'PENDING',
                deal: current || deal,
                providerStatus: current?.payoutProviderStatus,
                providerReference: current?.payoutProviderId,
                message: 'Another payout worker is handling this deal.'
            };
        }

        const payoutAmount = asMoney(deal.payoutAmount ?? asMoney(deal.itemAmount) + asMoney(deal.deliveryFee));

        let recipientCode = vendor.transferRecipientCode;
        if (PaymentProvider.activeProvider === 'FLUTTERWAVE') {
            recipientCode = `FLW:${accountBank}:${accountNumber}`;
        } else if (!recipientCode && PaymentProvider.activeProvider === 'PAYSTACK') {
            recipientCode = await PaymentProvider.createTransferRecipient(
                vendor.resolvedAccountName,
                accountNumber,
                accountBank
            );
        }

        if (!recipientCode) {
            const message = 'No payout recipient is configured for this seller.';
            const blocked = await prisma.escrowDeal.update({
                where: { id: deal.id },
                data: { payoutStatus: 'BLOCKED', payoutLastError: message }
            });
            return { status: 'BLOCKED', deal: blocked, message };
        }

        try {
            const result: PayoutResult = await PaymentProvider.disbursePayout(
                recipientCode,
                payoutAmount,
                payoutReference,
                `SecureShip Payout ${deal.orderTag}`
            );

            if (result.status === 'SUCCESS') {
                const finalized = await this.finalizePayoutSuccess(deal.id, {
                    providerReference: result.providerReference,
                    providerStatus: result.providerStatus,
                    amountNgn: payoutAmount,
                    currency: 'NGN'
                });
                return {
                    status: 'SUCCESS',
                    deal: finalized.deal,
                    receiptNumber: finalized.receiptNumber,
                    providerStatus: result.providerStatus,
                    providerReference: result.providerReference,
                    message: result.message
                };
            }

            if (result.status === 'FAILED') {
                const failed = await prisma.escrowDeal.update({
                    where: { id: deal.id },
                    data: {
                        payoutStatus: 'FAILED',
                        payoutProviderStatus: result.providerStatus || 'FAILED',
                        payoutProviderId: result.providerReference || deal.payoutProviderId,
                        payoutLastError: result.message || 'Processor rejected the transfer.'
                    }
                });
                return {
                    status: 'FAILED',
                    deal: failed,
                    providerStatus: result.providerStatus,
                    providerReference: result.providerReference,
                    message: result.message || 'Processor rejected the transfer.'
                };
            }

            // Queued / processing: the money has NOT reached the vendor yet.
            const pending = await prisma.escrowDeal.update({
                where: { id: deal.id },
                data: {
                    payoutStatus: 'PENDING',
                    payoutProviderStatus: result.providerStatus || 'PENDING',
                    payoutProviderId: result.providerReference || deal.payoutProviderId,
                    payoutLastError: null
                }
            });
            return {
                status: 'PENDING',
                deal: pending,
                providerStatus: result.providerStatus,
                providerReference: result.providerReference,
                message: result.message || 'Transfer queued. Awaiting processor confirmation.'
            };
        } catch (error: any) {
            const message = error?.response?.data?.message || error?.message || 'Payout request failed.';
            const blocked =
                /account|recipient|bank|invalid|suspended/i.test(message) &&
                !/timeout|network|socket|ECONN/i.test(message);

            const updated = await prisma.escrowDeal.update({
                where: { id: deal.id },
                data: {
                    payoutStatus: blocked ? 'BLOCKED' : 'FAILED',
                    payoutLastError: message.slice(0, 500)
                }
            });
            return {
                status: blocked ? 'BLOCKED' : 'FAILED',
                deal: updated,
                message
            };
        }
    }

    /**
     * Mark a payout successful and write the ledger. Idempotent for webhook
     * retries and concurrent reconciliation.
     */
    static async finalizePayoutSuccess(
        dealId: string,
        info: {
            providerReference?: string | null;
            providerStatus?: string | null;
            amountNgn?: number;
            currency?: string;
        }
    ): Promise<{ deal: EscrowDealRecord; receiptNumber: string | null; already: boolean }> {
        const outcome = await prisma.$transaction(
            async (tx) => {
                const rows = await tx.$queryRaw<Array<{ id: string }>>`
                    SELECT id FROM "EscrowDeal" WHERE id = ${dealId} FOR UPDATE
                `;
                if (!rows.length) throw new EscrowActionError('Escrow deal not found.', 'NOT_FOUND');

                const deal = await tx.escrowDeal.findUnique({ where: { id: dealId } });
                if (!deal) throw new EscrowActionError('Escrow deal not found.', 'NOT_FOUND');

                if (deal.payoutStatus === 'SUCCESS' && deal.status === 'RELEASED') {
                    return { type: 'already' as const, deal, receiptNumber: deal.payoutReceiptNumber };
                }

                if (!['RELEASE_PENDING', 'RELEASED'].includes(deal.status)) {
                    return {
                        type: 'mismatch' as const,
                        deal,
                        message: `Cannot finalize payout in state ${deal.status}.`
                    };
                }

                const expected = deal.payoutAmount != null
                    ? asMoney(deal.payoutAmount)
                    : asMoney(deal.itemAmount) + asMoney(deal.deliveryFee);

                if (info.amountNgn != null && Math.abs(asMoney(info.amountNgn) - expected) > 1) {
                    const mismatched = await tx.escrowDeal.update({
                        where: { id: deal.id },
                        data: {
                            payoutStatus: 'BLOCKED',
                            payoutProviderStatus: info.providerStatus || 'AMOUNT_MISMATCH',
                            payoutProviderId: info.providerReference || deal.payoutProviderId,
                            payoutLastError: `Processor amount mismatch: expected ₦${expected}, got ₦${asMoney(info.amountNgn)}.`
                        }
                    });
                    return {
                        type: 'mismatch' as const,
                        deal: mismatched,
                        message: mismatched.payoutLastError || 'Amount mismatch.'
                    };
                }

                if (info.currency && info.currency.toUpperCase() !== 'NGN') {
                    const mismatched = await tx.escrowDeal.update({
                        where: { id: deal.id },
                        data: {
                            payoutStatus: 'BLOCKED',
                            payoutProviderStatus: info.providerStatus || 'CURRENCY_MISMATCH',
                            payoutLastError: `Processor currency mismatch: expected NGN, got ${info.currency}.`
                        }
                    });
                    return {
                        type: 'mismatch' as const,
                        deal: mismatched,
                        message: mismatched.payoutLastError || 'Currency mismatch.'
                    };
                }

                const completedAt = new Date();
                const receiptNumber =
                    deal.payoutReceiptNumber ||
                    `NRS-${generateRef('INV').slice(0, 18).toUpperCase()}`;

                const updated = await tx.escrowDeal.update({
                    where: { id: deal.id },
                    data: {
                        status: 'RELEASED',
                        releasedAt: completedAt,
                        payoutStatus: 'SUCCESS',
                        payoutProviderId: info.providerReference || deal.payoutProviderId,
                        payoutProviderStatus: info.providerStatus || 'SUCCESSFUL',
                        payoutReceiptNumber: receiptNumber,
                        payoutCompletedAt: completedAt,
                        payoutLastError: null
                    }
                });

                const existingPayout = await tx.ledgerEntry.findFirst({
                    where: { dealId: deal.id, type: 'SELLER_PAYOUT' }
                });

                if (!existingPayout) {
                    const platformFeeAmount = asMoney(deal.platformFee);
                    await tx.ledgerEntry.createMany({
                        data: [
                            {
                                dealId: deal.id,
                                type: 'SELLER_PAYOUT',
                                direction: 'DEBIT',
                                amount: expected,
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
                }

                return { type: 'finalized' as const, deal: updated, receiptNumber };
            },
            { timeout: 15000 }
        );

        if (outcome.type === 'mismatch') {
            throw new EscrowActionError(outcome.message, 'PAYOUT_MISMATCH');
        }

        return {
            deal: outcome.deal,
            receiptNumber: outcome.receiptNumber,
            already: outcome.type === 'already'
        };
    }

    /**
     * Apply an authoritative transfer status from a webhook or API re-query.
     */
    static async applyTransferStatus(
        dealId: string,
        verification: TransferVerification
    ): Promise<PayoutOutcome> {
        const deal = await prisma.escrowDeal.findUnique({ where: { id: dealId } });
        if (!deal) return { status: 'FAILED', message: 'Escrow deal not found.' };

        // Never let a stray transfer callback mutate a deal that is not in the
        // payout lifecycle. In particular a forged/incorrect SUCCESS must not
        // mark a cancelled or refunded order as released.
        if (!['RELEASE_PENDING', 'RELEASED'].includes(deal.status)) {
            return {
                status: 'UNKNOWN',
                deal,
                providerStatus: verification.providerStatus,
                providerReference: verification.providerReference,
                message: `Deal is not awaiting a payout (${deal.status}).`
            };
        }

        if (deal.status === 'RELEASED' && deal.payoutStatus === 'SUCCESS') {
            return {
                status: 'SUCCESS',
                deal,
                receiptNumber: deal.payoutReceiptNumber,
                providerStatus: deal.payoutProviderStatus,
                providerReference: deal.payoutProviderId,
                message: 'Payout was already completed.'
            };
        }

        if (verification.status === 'SUCCESS') {
            try {
                const finalized = await this.finalizePayoutSuccess(deal.id, {
                    providerReference: verification.providerReference,
                    providerStatus: verification.providerStatus,
                    amountNgn: verification.amountNgn,
                    currency: verification.currency
                });
                return {
                    status: 'SUCCESS',
                    deal: finalized.deal,
                    receiptNumber: finalized.receiptNumber,
                    providerStatus: verification.providerStatus,
                    providerReference: verification.providerReference
                };
            } catch (error: any) {
                return {
                    status: error?.code === 'PAYOUT_MISMATCH' ? 'BLOCKED' : 'FAILED',
                    message: error.message
                };
            }
        }

        if (verification.status === 'FAILED') {
            const updated = await prisma.escrowDeal.update({
                where: { id: deal.id },
                data: {
                    payoutStatus: 'FAILED',
                    payoutProviderStatus: verification.providerStatus || 'FAILED',
                    payoutProviderId: verification.providerReference || deal.payoutProviderId,
                    payoutLastError: verification.message || 'Processor reported the transfer failed.'
                }
            });
            return {
                status: 'FAILED',
                deal: updated,
                providerStatus: verification.providerStatus,
                providerReference: verification.providerReference,
                message: verification.message
            };
        }

        if (verification.status === 'PENDING') {
            const updated = await prisma.escrowDeal.update({
                where: { id: deal.id },
                data: {
                    payoutStatus: 'PENDING',
                    payoutProviderStatus: verification.providerStatus || 'PENDING',
                    payoutProviderId: verification.providerReference || deal.payoutProviderId
                }
            });
            return {
                status: 'PENDING',
                deal: updated,
                providerStatus: verification.providerStatus,
                providerReference: verification.providerReference
            };
        }

        return {
            status: 'UNKNOWN',
            deal,
            providerStatus: verification.providerStatus,
            providerReference: verification.providerReference,
            message: verification.message || 'Transfer status is not known yet.'
        };
    }

    /**
     * Re-query the processor for a payout that is still in flight.
     */
    static async verifyPayout(dealId: string): Promise<PayoutOutcome> {
        const deal = await prisma.escrowDeal.findUnique({ where: { id: dealId } });
        if (!deal) return { status: 'FAILED', message: 'Escrow deal not found.' };
        if (deal.status !== 'RELEASE_PENDING') {
            return {
                status: deal.payoutStatus === 'SUCCESS' ? 'SUCCESS' : 'FAILED',
                deal,
                message: 'Deal is not awaiting payout.'
            };
        }

        const reference = deal.payoutReference || `PAY-${deal.reference}`;
        try {
            const verification = await PaymentProvider.verifyTransfer({
                id: deal.payoutProviderId,
                reference
            });
            return this.applyTransferStatus(deal.id, verification);
        } catch (error: any) {
            return {
                status: 'UNKNOWN',
                deal,
                message: error?.response?.data?.message || error?.message || 'Could not verify transfer.'
            };
        }
    }

    /**
     * Refund request. The deal enters REFUND_PENDING and becomes REFUNDED only
     * after the processor confirms the refund; a request is never recorded as
     * completed money movement.
     */
    static async requestRefund(
        dealReference: string,
        options: {
            reason: string;
            amount?: number;
            channel?: 'SLA' | 'DISPUTE' | 'RIDER' | 'ADMIN';
            allowedStatuses?: string[];
        }
    ): Promise<{ deal: EscrowDealRecord; refundAmount: number; refund: RefundOutcome }> {
        const allowed = options.allowedStatuses || ['SETTLED_LOCKED'];
        const outcome = await prisma.$transaction(
            async (tx) => {
                const rows = await tx.$queryRaw<Array<{ id: string }>>`
                    SELECT id FROM "EscrowDeal" WHERE reference = ${dealReference} FOR UPDATE
                `;
                if (!rows.length) throw new EscrowActionError('Escrow deal not found.', 'NOT_FOUND');

                const deal = await tx.escrowDeal.findUnique({ where: { id: rows[0].id } });
                if (!deal) throw new EscrowActionError('Escrow deal not found.', 'NOT_FOUND');

                if (deal.status === 'REFUNDED') {
                    return { type: 'already_refunded' as const, deal };
                }
                if (deal.status === 'REFUND_PENDING') {
                    return { type: 'already_pending' as const, deal };
                }
                if (!allowed.includes(deal.status)) {
                    throw new EscrowActionError(
                        `Cannot refund deal in state ${deal.status}.`,
                        'INVALID_STATE'
                    );
                }

                const funded = asMoney(deal.amountFunded);
                const requested = options.amount != null ? asMoney(options.amount) : asMoney(deal.totalAmount);
                const refundAmount = Math.min(requested, funded > 0 ? funded : requested);
                if (refundAmount <= 0) {
                    throw new EscrowActionError('Refund amount must be greater than zero.', 'INVALID_AMOUNT');
                }

                const refundReference = deal.refundReference || `REF-${deal.reference}`;
                const metadata = metadataObject(deal.metadata);
                const updated = await tx.escrowDeal.update({
                    where: { id: deal.id },
                    data: {
                        status: 'REFUND_PENDING',
                        refundStatus: 'PENDING',
                        refundReference,
                        refundAmount,
                        refundRequestedAt: new Date(),
                        refundLastError: null,
                        refundAttempts: 0,
                        disputeProofDeadline: null,
                        metadata: {
                            ...metadata,
                            refundReason: options.reason,
                            refundChannel: options.channel || 'ADMIN'
                        }
                    }
                });
                return { type: 'requested' as const, deal: updated, refundAmount };
            },
            { timeout: 15000 }
        );

        if (outcome.type === 'already_refunded') {
            return {
                deal: outcome.deal,
                refundAmount: asMoney(outcome.deal.refundAmount),
                refund: {
                    status: 'SUCCESS',
                    deal: outcome.deal,
                    providerStatus: outcome.deal.refundProviderStatus,
                    providerReference: outcome.deal.refundProviderId
                }
            };
        }

        if (outcome.type === 'already_pending') {
            const refund = await this.processRefund(outcome.deal.id);
            return {
                deal: refund.deal || outcome.deal,
                refundAmount: asMoney(outcome.deal.refundAmount),
                refund
            };
        }

        const refund = await this.processRefund(outcome.deal.id);
        return {
            deal: refund.deal || outcome.deal,
            refundAmount: outcome.refundAmount,
            refund
        };
    }

    static async cancelUnshippedDeal(dealReference: string, reason: string) {
        return this.requestRefund(dealReference, {
            reason,
            channel: 'SLA',
            allowedStatuses: ['SETTLED_LOCKED', 'DISPUTED'],
            amount: undefined
        });
    }

    /**
     * Rider-ghosting protection: refund the buyer's item + platform fee while
     * retaining the delivery fee for the rider, then let the refund machine
     * confirm the money actually returned.
     */
    static async refundRiderGhostedDeal(deal: EscrowDealRecord, reason: string) {
        const amount = asMoney(deal.itemAmount) + asMoney(deal.platformFee);
        return this.requestRefund(deal.reference, {
            reason,
            channel: 'RIDER',
            amount,
            allowedStatuses: ['DISPATCHED']
        });
    }

    /**
     * Send the refund to the processor. Idempotent: if a previous response was
     * lost, the existing refund is located before another POST is attempted.
     */
    static async processRefund(dealId: string): Promise<RefundOutcome> {
        const deal = await prisma.escrowDeal.findUnique({ where: { id: dealId } });
        if (!deal) return { status: 'FAILED', message: 'Escrow deal not found.' };
        if (deal.status === 'REFUNDED' && deal.refundStatus === 'SUCCESS') {
            return {
                status: 'SUCCESS',
                deal,
                providerStatus: deal.refundProviderStatus,
                providerReference: deal.refundProviderId
            };
        }
        if (deal.status !== 'REFUND_PENDING') {
            return { status: 'FAILED', deal, message: `Deal is not awaiting refund (${deal.status}).` };
        }
        if (deal.refundStatus === 'PROCESSING') {
            if (deal.refundProviderId) {
                // The processor already accepted the refund. Never submit a
                // second one; ask the processor for the authoritative status.
                return this.verifyRefund(deal.id);
            }

            const lastAttempt = deal.refundLastAttemptAt?.getTime() ?? 0;
            if (Date.now() - lastAttempt < REFUND_CLAIM_STALE_MS) {
                return {
                    status: 'PENDING',
                    deal,
                    providerStatus: deal.refundProviderStatus,
                    providerReference: deal.refundProviderId,
                    message: 'Refund is in progress.'
                };
            }

            // A previous worker crashed after claiming the refund but before
            // recording the processor response. Release the stale claim; the
            // retry path below re-queries the processor by transaction ID
            // before submitting anything, so this cannot double-refund.
            const recovered = await prisma.escrowDeal.updateMany({
                where: {
                    id: deal.id,
                    status: 'REFUND_PENDING',
                    refundStatus: 'PROCESSING',
                    refundLastAttemptAt: deal.refundLastAttemptAt
                },
                data: {
                    refundStatus: 'FAILED',
                    refundLastError: 'Recovered a stale refund claim; verifying with the processor before retry.'
                }
            });
            if (recovered.count === 0) {
                return {
                    status: 'PENDING',
                    deal,
                    message: 'Refund is being recovered by another worker.'
                };
            }
            return this.processRefund(deal.id);
        }
        if (deal.refundAttempts >= MAX_REFUND_ATTEMPTS) {
            return {
                status: 'FAILED',
                deal,
                message: deal.refundLastError || 'Refund retry limit reached. Manual review required.'
            };
        }

        const provider = (deal.paymentProvider || PaymentProvider.activeProvider) as PaymentGatewayName;
        const originalTransactionId = await this.resolveOriginalTransactionId(deal, provider);

        if (!originalTransactionId) {
            const failed = await prisma.escrowDeal.update({
                where: { id: deal.id },
                data: {
                    refundStatus: 'FAILED',
                    refundLastError: 'Original payment transaction ID is missing; refund needs manual review.',
                    refundLastAttemptAt: new Date()
                }
            });
            return { status: 'FAILED', deal: failed, message: failed.refundLastError || undefined };
        }

        // If a previous POST may have reached the processor, look for the
        // refund before submitting a second one.
        if (deal.refundAttempts > 0 && !deal.refundProviderId) {
            try {
                const existing = await PaymentProvider.findRefundForTransaction(
                    provider,
                    originalTransactionId,
                    deal.refundLastAttemptAt || deal.refundRequestedAt || new Date(Date.now() - 24 * 60 * 60 * 1000)
                );
                if (existing) {
                    return this.applyRefundStatus(deal.id, existing);
                }
            } catch (lookupError: any) {
                console.warn('[Refund Lookup Warning]:', lookupError?.message);
            }
        }

        const now = new Date();
        const claimed = await prisma.escrowDeal.updateMany({
            where: {
                id: deal.id,
                status: 'REFUND_PENDING',
                OR: [
                    { refundStatus: 'PENDING', refundAttempts: 0 },
                    { refundStatus: 'FAILED' }
                ]
            },
            data: {
                refundStatus: 'PROCESSING',
                refundAttempts: { increment: 1 },
                refundLastAttemptAt: now,
                refundLastError: null
            }
        });

        if (claimed.count === 0) {
            const current = await prisma.escrowDeal.findUnique({ where: { id: deal.id } });
            return {
                status: current?.refundStatus === 'SUCCESS' ? 'SUCCESS' : 'PENDING',
                deal: current || deal,
                message: 'Another refund worker is handling this deal.'
            };
        }

        const refundAmount = asMoney(deal.refundAmount ?? deal.totalAmount);
        const refundReference = deal.refundReference || `REF-${deal.reference}`;
        const reason = metadataObject(deal.metadata).refundReason || 'SecureShip buyer refund';

        try {
            const result: RefundResult = await PaymentProvider.refundTransaction(
                provider,
                originalTransactionId,
                refundAmount,
                refundReference,
                reason
            );

            if (result.status === 'SUCCESS') {
                const finalized = await this.finalizeRefundSuccess(deal.id, result);
                return {
                    status: 'SUCCESS',
                    deal: finalized,
                    providerStatus: result.providerStatus,
                    providerReference: result.providerId,
                    message: result.message
                };
            }

            if (result.status === 'FAILED') {
                const failed = await prisma.escrowDeal.update({
                    where: { id: deal.id },
                    data: {
                        refundStatus: 'FAILED',
                        refundProviderId: result.providerId || deal.refundProviderId,
                        refundProviderStatus: result.providerStatus || 'FAILED',
                        refundLastError: result.message || 'Processor rejected the refund.'
                    }
                });
                return {
                    status: 'FAILED',
                    deal: failed,
                    providerStatus: result.providerStatus,
                    providerReference: result.providerId,
                    message: result.message || 'Processor rejected the refund.'
                };
            }

            const pending = await prisma.escrowDeal.update({
                where: { id: deal.id },
                data: {
                    refundStatus: 'PENDING',
                    refundProviderId: result.providerId || deal.refundProviderId,
                    refundProviderStatus: result.providerStatus || 'PENDING',
                    refundLastError: null
                }
            });
            return {
                status: 'PENDING',
                deal: pending,
                providerStatus: result.providerStatus,
                providerReference: result.providerId,
                message: result.message || 'Refund submitted; awaiting processor confirmation.'
            };
        } catch (error: any) {
            const message = error?.response?.data?.message || error?.message || 'Refund request failed.';
            const failed = await prisma.escrowDeal.update({
                where: { id: deal.id },
                data: {
                    refundStatus: 'FAILED',
                    refundLastError: message.slice(0, 500)
                }
            });
            return { status: 'FAILED', deal: failed, message };
        }
    }

    private static async resolveOriginalTransactionId(
        deal: EscrowDealRecord,
        provider: PaymentGatewayName
    ): Promise<string | null> {
        const metadata = metadataObject(deal.metadata);
        const stored =
            metadata.providerTxId ??
            metadata.providerTransactionId ??
            metadata.refundSourceTransactionId;
        if (stored != null) return String(stored);

        const candidates = Array.from(
            new Set([deal.externalReference, deal.reference].filter(Boolean) as string[])
        );
        for (const reference of candidates) {
            try {
                const verification = await PaymentProvider.verifyTransaction(provider, reference);
                if (verification.providerId != null) return String(verification.providerId);
            } catch {
                // Try the next reference; the original funding may be stored
                // under the virtual account order ref.
            }
        }
        return null;
    }

    /**
     * Apply an authoritative refund status from a webhook or API re-query.
     */
    static async applyRefundStatus(dealId: string, result: RefundResult): Promise<RefundOutcome> {
        const deal = await prisma.escrowDeal.findUnique({ where: { id: dealId } });
        if (!deal) return { status: 'FAILED', message: 'Escrow deal not found.' };

        if (deal.status === 'REFUNDED' && deal.refundStatus === 'SUCCESS') {
            return {
                status: 'SUCCESS',
                deal,
                providerStatus: deal.refundProviderStatus,
                providerReference: deal.refundProviderId,
                message: 'Refund was already completed.'
            };
        }

        // A refund callback must never mutate a deal that is not awaiting one.
        if (deal.status !== 'REFUND_PENDING') {
            return {
                status: 'UNKNOWN',
                deal,
                providerStatus: result.providerStatus,
                providerReference: result.providerId || deal.refundProviderId,
                message: `Deal is not awaiting a refund (${deal.status}).`
            };
        }

        if (result.status === 'SUCCESS') {
            try {
                const finalized = await this.finalizeRefundSuccess(deal.id, result);
                return {
                    status: 'SUCCESS',
                    deal: finalized,
                    providerStatus: result.providerStatus,
                    providerReference: result.providerId || deal.refundProviderId,
                    message: result.message
                };
            } catch (error: any) {
                return { status: 'FAILED', message: error.message };
            }
        }

        if (result.status === 'FAILED') {
            const updated = await prisma.escrowDeal.update({
                where: { id: deal.id },
                data: {
                    refundStatus: 'FAILED',
                    refundProviderId: result.providerId || deal.refundProviderId,
                    refundProviderStatus: result.providerStatus || 'FAILED',
                    refundLastError: result.message || 'Processor reported the refund failed.'
                }
            });
            return {
                status: 'FAILED',
                deal: updated,
                providerStatus: result.providerStatus,
                providerReference: result.providerId,
                message: result.message
            };
        }

        const updated = await prisma.escrowDeal.update({
            where: { id: deal.id },
            data: {
                refundStatus: 'PENDING',
                refundProviderId: result.providerId || deal.refundProviderId,
                refundProviderStatus: result.providerStatus || 'PENDING'
            }
        });
        return {
            status: 'PENDING',
            deal: updated,
            providerStatus: result.providerStatus,
            providerReference: result.providerId,
            message: result.message
        };
    }

    static async verifyRefund(dealId: string): Promise<RefundOutcome> {
        const deal = await prisma.escrowDeal.findUnique({ where: { id: dealId } });
        if (!deal) return { status: 'FAILED', message: 'Escrow deal not found.' };
        if (deal.status !== 'REFUND_PENDING') {
            return {
                status: deal.refundStatus === 'SUCCESS' ? 'SUCCESS' : 'FAILED',
                deal,
                message: 'Deal is not awaiting a refund.'
            };
        }
        if (!deal.refundProviderId) {
            return { status: 'UNKNOWN', deal, message: 'No processor refund ID recorded yet.' };
        }

        const provider = (deal.paymentProvider || PaymentProvider.activeProvider) as PaymentGatewayName;
        try {
            const result = await PaymentProvider.verifyRefund(provider, deal.refundProviderId);
            return this.applyRefundStatus(deal.id, result);
        } catch (error: any) {
            return {
                status: 'UNKNOWN',
                deal,
                message: error?.response?.data?.message || error?.message || 'Could not verify refund.'
            };
        }
    }

    static async finalizeRefundSuccess(dealId: string, result: RefundResult): Promise<EscrowDealRecord> {
        const outcome = await prisma.$transaction(
            async (tx) => {
                const rows = await tx.$queryRaw<Array<{ id: string }>>`
                    SELECT id FROM "EscrowDeal" WHERE id = ${dealId} FOR UPDATE
                `;
                if (!rows.length) throw new EscrowActionError('Escrow deal not found.', 'NOT_FOUND');

                const deal = await tx.escrowDeal.findUnique({ where: { id: dealId } });
                if (!deal) throw new EscrowActionError('Escrow deal not found.', 'NOT_FOUND');

                if (deal.status === 'REFUNDED' && deal.refundStatus === 'SUCCESS') {
                    return { deal, already: true };
                }

                if (deal.status !== 'REFUND_PENDING') {
                    throw new EscrowActionError(
                        `Cannot finalize a refund in state ${deal.status}.`,
                        'INVALID_STATE'
                    );
                }

                const expected = asMoney(deal.refundAmount ?? deal.totalAmount);
                if (result.amountNgn != null && Math.abs(asMoney(result.amountNgn) - expected) > 1) {
                    const mismatched = await tx.escrowDeal.update({
                        where: { id: deal.id },
                        data: {
                            refundStatus: 'FAILED',
                            refundProviderStatus: result.providerStatus || 'AMOUNT_MISMATCH',
                            refundProviderId: result.providerId || deal.refundProviderId,
                            refundLastError: `Processor refund amount mismatch: expected ₦${expected}, got ₦${asMoney(result.amountNgn)}.`
                        }
                    });
                    return { deal: mismatched, already: false, mismatch: true };
                }

                const completedAt = new Date();
                const updated = await tx.escrowDeal.update({
                    where: { id: deal.id },
                    data: {
                        status: 'REFUNDED',
                        refundStatus: 'SUCCESS',
                        refundProviderId: result.providerId || deal.refundProviderId,
                        refundProviderStatus: result.providerStatus || 'COMPLETED',
                        refundCompletedAt: completedAt,
                        refundLastError: null
                    }
                });

                const existingRefund = await tx.ledgerEntry.findFirst({
                    where: { dealId: deal.id, type: 'BUYER_REFUND' }
                });
                if (!existingRefund) {
                    await tx.ledgerEntry.create({
                        data: {
                            dealId: deal.id,
                            type: 'BUYER_REFUND',
                            direction: 'DEBIT',
                            amount: expected,
                            description: `Buyer refund for ${deal.orderTag}`
                        }
                    });
                }

                // Rider-ghosting refunds retain the delivery fee for the rider.
                const metadata = metadataObject(deal.metadata);
                if (metadata.refundChannel === 'RIDER' && asMoney(deal.deliveryFee) > 0) {
                    const existingDelivery = await tx.ledgerEntry.findFirst({
                        where: { dealId: deal.id, type: 'DELIVERY_FEE' }
                    });
                    if (!existingDelivery) {
                        await tx.ledgerEntry.create({
                            data: {
                                dealId: deal.id,
                                type: 'DELIVERY_FEE',
                                direction: 'DEBIT',
                                amount: asMoney(deal.deliveryFee),
                                description: `Rider logistics fee retained (buyer unavailable) for ${deal.orderTag}`
                            }
                        });
                    }
                }

                const dispute = await tx.dispute.findUnique({ where: { dealId: deal.id } });
                if (dispute && dispute.status !== 'RESOLVED_REFUND') {
                    await tx.dispute.update({
                        where: { id: dispute.id },
                        data: {
                            status: 'RESOLVED_REFUND',
                            resolutionNotes: dispute.resolutionNotes || 'Refund confirmed by payment processor.',
                            resolvedAt: completedAt
                        }
                    });
                }

                return { deal: updated, already: false, mismatch: false };
            },
            { timeout: 15000 }
        );

        if (outcome.mismatch) {
            throw new EscrowActionError('Refund amount mismatch; records not marked completed.', 'REFUND_MISMATCH');
        }
        return outcome.deal;
    }

    /**
     * Auto-release the seller when the buyer stays silent past the inspection
     * deadline, or when a disputed buyer fails to submit proof. The payout is
     * still confirmed asynchronously before the deal becomes RELEASED.
     */
    static async autoReleaseToSeller(dealId: string, reason: string): Promise<ReleaseOutcome | null> {
        return this.authorizeRelease(dealId, 'AUTO', reason, ['DISPATCHED', 'DISPUTED']);
    }

    /**
     * Admin dispute resolution in favour of the seller.
     */
    static async releaseForDispute(dealId: string, reason: string): Promise<ReleaseOutcome | null> {
        return this.authorizeRelease(dealId, 'DISPUTE', reason, ['DISPATCHED', 'DISPUTED', 'SETTLED_LOCKED']);
    }

    /**
     * Reconcile queued / failed payouts. Called by the background job.
     */
    static async reconcilePayouts(limit = 25): Promise<void> {
        const cutoff = new Date(Date.now() - PAYOUT_VERIFY_DELAY_MS);
        const deals = await prisma.escrowDeal.findMany({
            where: {
                status: 'RELEASE_PENDING',
                payoutStatus: { in: ['PENDING', 'PROCESSING', 'FAILED'] },
                OR: [{ payoutLastAttemptAt: null }, { payoutLastAttemptAt: { lt: cutoff } }]
            },
            orderBy: { payoutLastAttemptAt: 'asc' },
            take: limit
        });

        for (const deal of deals) {
            try {
                if (deal.payoutStatus === 'FAILED') {
                    if (deal.payoutAttempts >= MAX_PAYOUT_ATTEMPTS) continue;
                    const lastAttempt = deal.payoutLastAttemptAt?.getTime() ?? 0;
                    if (Date.now() - lastAttempt < PAYOUT_RETRY_DELAY_MS) continue;
                    await this.processPayout(deal.id);
                    continue;
                }

                const outcome = await this.verifyPayout(deal.id);
                if (outcome.status === 'UNKNOWN' && deal.payoutAttempts > 0) {
                    const lastAttempt = deal.payoutLastAttemptAt?.getTime() ?? 0;
                    if (Date.now() - lastAttempt > 10 * 60 * 1000) {
                        await prisma.escrowDeal.updateMany({
                            where: {
                                id: deal.id,
                                status: 'RELEASE_PENDING',
                                payoutStatus: { in: ['PENDING', 'PROCESSING'] }
                            },
                            data: {
                                payoutStatus: 'FAILED',
                                payoutLastError: 'Processor has no record of this transfer; safe to retry by reference.'
                            }
                        });
                    }
                }
            } catch (error: any) {
                console.error(`[Payout Reconcile Error] ${deal.reference}:`, error?.message);
            }
        }
    }

    /**
     * Reconcile refunds that were accepted but not confirmed, or whose POST
     * response was lost. Never submits a blind duplicate.
     */
    static async reconcileRefunds(limit = 25): Promise<void> {
        const cutoff = new Date(Date.now() - REFUND_VERIFY_DELAY_MS);
        const deals = await prisma.escrowDeal.findMany({
            where: {
                status: 'REFUND_PENDING',
                refundStatus: { in: ['PENDING', 'PROCESSING', 'FAILED'] },
                OR: [{ refundLastAttemptAt: null }, { refundLastAttemptAt: { lt: cutoff } }]
            },
            orderBy: { refundLastAttemptAt: 'asc' },
            take: limit
        });

        for (const deal of deals) {
            try {
                if (deal.refundAttempts >= MAX_REFUND_ATTEMPTS && deal.refundStatus === 'FAILED') continue;

                if (deal.refundProviderId) {
                    await this.verifyRefund(deal.id);
                    continue;
                }

                const lastAttempt = deal.refundLastAttemptAt?.getTime() ?? 0;
                if (Date.now() - lastAttempt < REFUND_RETRY_DELAY_MS) continue;
                await this.processRefund(deal.id);
            } catch (error: any) {
                console.error(`[Refund Reconcile Error] ${deal.reference}:`, error?.message);
            }
        }
    }
}
