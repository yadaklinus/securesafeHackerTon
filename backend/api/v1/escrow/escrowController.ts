import { Request, Response } from 'express';
import { z } from 'zod';
import prisma from '@/lib/prisma';
import { generateRef } from '@/lib/crypto';
import { EscrowProvider } from '@/services/escrowProvider';
import { ForensicsProvider } from '@/services/forensicsProvider';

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

/**
 * Create a new Bank-Agnostic Escrow Deal with idempotency guard & automatic crowd-scammer check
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

    const { buyerPhone, sellerPhone, itemTitle, itemAmount, deliveryFee, autoProvisionAccount } = parsed.data;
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

        const sellerProfile = await prisma.vendorProfile.findUnique({ where: { phone: sellerPhone } });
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
                status: sellerProfile ? 'VENDOR_CONFIRMED' : 'INITIATED',
                itemAmount,
                deliveryFee,
                platformFee,
                totalAmount
            }
        });

        if (autoProvisionAccount) {
            deal = await EscrowProvider.provisionVirtualAccount(deal.id);
        }

        return res.status(201).json({
            status: 'OK',
            message: 'Escrow deal created.',
            data: deal
        });
    } catch (error: any) {
        console.error('[Escrow Create Error]:', error);
        return res.status(500).json({ status: 'ERROR', message: 'Failed to create escrow deal.' });
    }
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
        const result = await EscrowProvider.releaseWithPin(reference, parsed.data.pin);
        return res.status(200).json({
            status: 'OK',
            message: 'Funds released to seller.',
            data: result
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
            include: { ledgerEntries: true, dispute: true }
        });

        if (!deal) {
            return res.status(404).json({ status: 'ERROR', message: 'Escrow deal not found.' });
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

    try {
        const records = await prisma.escrowDeal.findMany({
            take: limit + 1,
            where: userId ? { OR: [{ buyerId: userId }, { sellerId: userId }] } : {},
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
