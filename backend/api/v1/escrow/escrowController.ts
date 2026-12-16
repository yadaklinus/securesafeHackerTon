import { Request, Response } from 'express';
import { z } from 'zod';
import prisma from '@/lib/prisma';
import { generateRef } from '@/lib/crypto';
import { EscrowProvider } from '@/services/escrowProvider';
import { ForensicsProvider } from '@/services/forensicsProvider';
import { WhatsAppService } from '@/services/whatsappService';
import { normalizePhone, phoneVariants } from '@/lib/magicLink';
import { getDealParticipantRole } from '@/lib/dealAccess';

export const createEscrowSchema = z.object({
    buyerPhone: z.string().min(10).max(20),
    sellerPhone: z.string().min(10).max(20),
    itemTitle: z.string().min(2).max(120),
    category: z.enum(['FOOD', 'GADGET', 'HOSTEL', 'AGRO', 'GENERAL']).optional(),
    itemAmount: z.number().positive().min(500),
    deliveryFee: z.number().nonnegative().optional().default(0),
    autoProvisionAccount: z.boolean().optional().default(true)
});

export const parseDealSchema = z.object({
    message: z.string().min(5).max(500),
    buyerPhone: z.string().min(10).max(20)
});

export const releaseEscrowSchema = z.object({
    pin: z.string().regex(/^\d{4}$/, 'Release PIN must be 4 digits')
});

const DEAL_INCLUDE = {
    buyer: { select: { id: true, username: true, fullName: true, phone: true } },
    seller: { select: { id: true, username: true, fullName: true, phone: true } },
    dispute: {
        include: {
            evidence: { orderBy: { createdAt: 'asc' as const } }
        }
    }
};

/**
 * Create a new Bank-Agnostic Escrow Deal with idempotency guard & automatic crowd-scammer check.
 * Mirrors the WhatsApp bot flow: vendors get an instant single-use payment account,
 * other sellers are asked to confirm the order on WhatsApp first.
 */
export async function createEscrow(req: Request, res: Response) {
    const parsed = createEscrowSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Validation failed', errors: parsed.error.issues });
    }

    const idempotencyKey = req.headers['x-idempotency-key'] as string | undefined;
    if (idempotencyKey) {
        const existing = await prisma.escrowDeal.findUnique({ where: { idempotencyKey } });
        if (existing) {
            return res.status(409).json({ status: 'ERROR', message: 'Escrow deal already created.', data: existing });
        }
    }

    const { itemTitle, itemAmount, deliveryFee, autoProvisionAccount } = parsed.data;
    const sellerPhone = normalizePhone(parsed.data.sellerPhone);
    const requestedBuyerPhone = normalizePhone(parsed.data.buyerPhone);

    if (!sellerPhone || !requestedBuyerPhone) {
        return res.status(400).json({ status: 'ERROR', message: 'Enter valid buyer and seller phone numbers.' });
    }

    // A logged-in buyer can only open deals funded from their own WhatsApp number.
    const accountPhones = [req.user?.phone, req.user?.whatsappId].filter(Boolean) as string[];
    if (req.user && !req.user.isStaff) {
        const matchesAccount = accountPhones.some(
            (phone) => normalizePhone(phone) === requestedBuyerPhone
        );
        if (!matchesAccount) {
            return res.status(403).json({
                status: 'ERROR',
                message: 'The buyer phone must match the WhatsApp number on your SecureShip account.'
            });
        }
    }

    const buyerPhone = requestedBuyerPhone;
    const category = parsed.data.category || EscrowProvider.inferCategory(itemTitle);
    const platformFee = EscrowProvider.calculatePlatformFee(itemAmount);
    const totalAmount = itemAmount + deliveryFee + platformFee;

    try {
        // Pre-deal crowd scammer check on seller phone
        const scamCheck = await ForensicsProvider.checkCrowdLedger('PHONE', sellerPhone);
        if (scamCheck.flagged) {
            return res.status(403).json({
                status: 'BLOCKED',
                message: 'Seller phone is flagged in SecureShip Crowd Scammer Ledger.',
                report: scamCheck.report
            });
        }

        const sellerProfile = await prisma.vendorProfile.findFirst({
            where: { phone: { in: phoneVariants(sellerPhone) } }
        });
        const shouldProvisionNow = Boolean(sellerProfile) && autoProvisionAccount;
        const reference = generateRef('ESC');
        const orderTag = EscrowProvider.generateOrderTag();

        let deal = await prisma.escrowDeal.create({
            data: {
                reference,
                orderTag,
                idempotencyKey,
                buyerId: req.user?.id,
                sellerId: sellerProfile?.userId,
                buyerPhone,
                sellerPhone,
                itemTitle,
                category,
                status: shouldProvisionNow ? 'VENDOR_CONFIRMED' : 'INITIATED',
                itemAmount,
                deliveryFee,
                platformFee,
                totalAmount
            },
            include: DEAL_INCLUDE
        });

        if (shouldProvisionNow) {
            let provisioned;
            try {
                provisioned = await EscrowProvider.provisionVirtualAccount(deal.id);
            } catch (err: any) {
                await prisma.escrowDeal.update({
                    where: { id: deal.id },
                    data: { status: 'CANCELLED' }
                });
                await Promise.allSettled([
                    WhatsAppService.sendInteractiveCard(
                        deployPhone(deal.buyerPhone),
                        `❌ Could not generate a payment account for *${deal.orderTag}* (${deal.itemTitle}): ${err.message}`
                    ),
                    WhatsAppService.sendInteractiveCard(
                        deal.sellerPhone,
                        `❌ *${deal.orderTag}* was cancelled because a payment account could not be generated.`
                    )
                ]);
                return res.status(502).json({
                    status: 'ERROR',
                    message: err.message || 'Payment account could not be generated. Try again shortly.'
                });
            }

            await sendPaymentAccountMessages(provisioned);
            const fresh = await prisma.escrowDeal.findUnique({ where: { id: deal.id }, include: DEAL_INCLUDE });
            return res.status(201).json({
                status: 'OK',
                message: 'Escrow deal created.',
                data: fresh || provisioned
            });
        }

        // Non-vendor sellers (and deferred provisioning) confirm the order on WhatsApp.
        await WhatsAppService.sendInteractiveCard(
            deal.buyerPhone,
            `⏳ *Order Request Sent: ${deal.orderTag}*\n` +
                `Item: *${itemTitle}*\n` +
                `Your Price: *₦${itemAmount.toLocaleString()}* (+ ₦${platformFee.toLocaleString()} fee)\n` +
                `Seller: ${sellerPhone}\n\n` +
                `Waiting for the seller to confirm the price & availability. As soon as they accept, we'll send your Single-Use Payment Account.`
        ).catch(() => null);

        const sellerAlert = await WhatsAppService.sendInteractiveCard(
            deal.sellerPhone,
            `🔔 *${deal.orderTag} | PRICE CONFIRMATION*\n` +
                `Item: *${itemTitle}*\n` +
                `Buyer (${buyerPhone}) wants to pay: *₦${itemAmount.toLocaleString()}*\n\n` +
                `Swipe-reply to this message:\n` +
                `• *accept* — confirm ₦${itemAmount.toLocaleString()} & send buyer payment account\n` +
                `• Or reply \`PRICE 45000\` to counter-offer\n` +
                `• *decline* — cancel this order` +
                (sellerProfile ? '' : `\n\n💡 New seller? Reply *3* first to link your payout bank account.`)
        ).catch(() => null);

        if (sellerAlert?.messageId) {
            deal = await prisma.escrowDeal.update({
                where: { id: deal.id },
                data: { whatsappContextId: sellerAlert.messageId },
                include: DEAL_INCLUDE
            });
        }

        return res.status(201).json({
            status: 'OK',
            message: 'Escrow deal created. The seller has been asked to confirm on WhatsApp.',
            data: deal
        });
    } catch (error: any) {
        console.error('[Escrow Create Error]:', error);
        return res.status(500).json({ status: 'ERROR', message: 'Failed to create escrow deal.' });
    }
}

function deployPhone(phone: string): string {
    return normalizePhone(phone) || phone;
}

async function sendPaymentAccountMessages(provisioned: any) {
    await Promise.allSettled([
        WhatsAppService.sendInteractiveCard(
            deployPhone(provisioned.buyerPhone),
            `🔒 *Seller Confirmed ${provisioned.orderTag}!*\n` +
                `Item: *${provisioned.itemTitle}*\n` +
                `Price: ₦${Number(provisioned.itemAmount).toLocaleString()}\n` +
                `Escrow Fee: ₦${Number(provisioned.platformFee).toLocaleString()}\n` +
                `*Total to Pay: ₦${Number(provisioned.totalAmount).toLocaleString()}*\n\n` +
                `🏦 *Pay into this Single-Use Account:*\n` +
                `Bank: *${provisioned.virtualBankName}*\n` +
                `Account No: *${provisioned.virtualAccountNo}*\n\n` +
                `✅ Works from any Nigerian bank app or USSD.\n` +
                `⏳ We'll notify the seller automatically once bank settlement confirms.`
        ),
        WhatsAppService.sendInteractiveCard(
            provisioned.sellerPhone,
            `✅ *${provisioned.orderTag}* confirmed at ₦${Number(provisioned.itemAmount).toLocaleString()}. Payment account sent to buyer.`
        )
    ]);
}

/**
 * Natural-Language Deal Parser & Instant Escrow Lock
 */
export async function parseAndCreateEscrow(req: Request, res: Response) {
    const parsed = parseDealSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Validation failed', errors: parsed.error.issues });
    }

    const intent = EscrowProvider.parseNaturalLanguageDeal(parsed.data.message);
    if (!intent) {
        return res.status(422).json({
            status: 'ERROR',
            message: 'Could not parse deal. Try: "Buying iPhone 11 screen from 08031234567 for 45000"'
        });
    }

    req.body = {
        buyerPhone: parsed.data.buyerPhone,
        sellerPhone: intent.sellerPhone,
        itemTitle: intent.itemTitle,
        category: intent.category,
        itemAmount: intent.amount,
        deliveryFee: 0,
        autoProvisionAccount: true
    };
    return createEscrow(req, res);
}

/**
 * Release Escrowed Funds using the 4-Digit Buyer Delivery PIN
 */
export async function releaseEscrow(req: Request, res: Response) {
    const reference = String(req.params.reference);
    const parsed = releaseEscrowSchema.safeParse(req.body);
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
        if (role === 'SELLER') {
            return res.status(403).json({ status: 'ERROR', message: 'Only the buyer can release escrowed funds.' });
        }

        const result = await EscrowProvider.releaseWithPin(reference, parsed.data.pin);
        const sellerPayoutAmount =
            Number(result.deal.itemAmount) + Number(result.deal.deliveryFee);
        const payoutStatus = result.payout.status;

        const buyerMessage =
            payoutStatus === 'SUCCESS'
                ? `✅ *${deal.orderTag} confirmed.* ₦${sellerPayoutAmount.toLocaleString()} has been released to the seller.\nReceipt: ${result.receiptNumber}`
                : payoutStatus === 'PENDING' || payoutStatus === 'PROCESSING'
                ? `✅ *${deal.orderTag} confirmed.* Release approved. ₦${sellerPayoutAmount.toLocaleString()} is being transferred to the seller; you will be notified when the bank confirms it.\nReceipt: ${result.receiptNumber}`
                : `⚠️ *${deal.orderTag} confirmed*, but the seller payout could not be sent yet. Our team will review it. Receipt: ${result.receiptNumber}`;

        const sellerMessage =
            payoutStatus === 'SUCCESS'
                ? `💰 *${deal.orderTag} payout sent!* ₦${sellerPayoutAmount.toLocaleString()} has been sent to your payout account.`
                : payoutStatus === 'PENDING' || payoutStatus === 'PROCESSING'
                ? `⏳ *${deal.orderTag} release approved.* ₦${sellerPayoutAmount.toLocaleString()} is being transferred to your payout account. You will be notified when the bank confirms it.`
                : `⚠️ *${deal.orderTag} release approved*, but the payout could not be sent. Please check your payout bank details or contact support.`;

        await Promise.allSettled([
            WhatsAppService.sendInteractiveCard(deal.buyerPhone, buyerMessage),
            WhatsAppService.sendInteractiveCard(deal.sellerPhone, sellerMessage)
        ]);

        return res.status(200).json({
            status: 'OK',
            message:
                payoutStatus === 'SUCCESS'
                    ? 'Funds released to seller.'
                    : payoutStatus === 'PENDING' || payoutStatus === 'PROCESSING'
                    ? 'Release approved. The seller payout is being processed by the bank.'
                    : 'Release approved, but the seller payout needs attention.',
            data: { ...result, sellerPayoutAmount }
        });
    } catch (error: any) {
        return res.status(400).json({ status: 'ERROR', message: error.message || 'Failed to release escrow.' });
    }
}

export async function getEscrow(req: Request, res: Response) {
    const reference = String(req.params.reference);
    try {
        const deal = await prisma.escrowDeal.findUnique({
            where: { reference },
            include: { ...DEAL_INCLUDE, ledgerEntries: true }
        });

        if (!deal) {
            return res.status(404).json({ status: 'ERROR', message: 'Escrow deal not found.' });
        }

        if (!getDealParticipantRole(deal, req.user)) {
            return res.status(403).json({ status: 'ERROR', message: 'You do not have access to this deal.' });
        }

        return res.status(200).json({ status: 'OK', data: deal });
    } catch {
        return res.status(500).json({ status: 'ERROR', message: 'Failed to retrieve escrow deal.' });
    }
}

export async function listEscrows(req: Request, res: Response) {
    const limit = Math.min(Number(req.query.limit) || 20, 100);
    const cursor = req.query.cursor as string | undefined;
    const userId = req.user?.isStaff ? undefined : req.user?.id;

    const accountPhones = [req.user?.phone, req.user?.whatsappId].filter(Boolean) as string[];
    const variants = Array.from(
        new Set(accountPhones.flatMap((phone) => phoneVariants(phone)))
    );

    const where = userId
        ? {
              OR: [
                  { buyerId: userId },
                  { sellerId: userId },
                  ...(variants.length
                      ? [{ buyerPhone: { in: variants } }, { sellerPhone: { in: variants } }]
                      : [])
              ]
          }
        : {};

    try {
        const records = await prisma.escrowDeal.findMany({
            take: limit + 1,
            where,
            include: DEAL_INCLUDE,
            cursor: cursor ? { id: cursor } : undefined,
            orderBy: { createdAt: 'desc' }
        });

        const hasMore = records.length > limit;
        const data = hasMore ? records.slice(0, limit) : records;
        const nextCursor = hasMore ? data[data.length - 1].id : null;

        return res.status(200).json({
            status: 'OK',
            data,
            pagination: { hasMore, nextCursor }
        });
    } catch {
        return res.status(500).json({ status: 'ERROR', message: 'Failed to list escrow deals.' });
    }
}
