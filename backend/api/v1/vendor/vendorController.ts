import { Request, Response } from 'express';
import { z } from 'zod';
import prisma from '@/lib/prisma';
import { VendorProvider } from '@/services/vendorProvider';
import { DisputeProvider } from '@/services/disputeProvider';
import { WhatsAppService } from '@/services/whatsappService';

export const onboardVendorSchema = z.object({
    phone: z.string().min(10).max(20),
    businessName: z.string().min(2).max(100).optional(),
    socialHandle: z.string().max(60).optional(),
    bankCode: z.string().min(3).max(10),
    bankName: z.string().min(2).max(80),
    accountNumber: z.string().regex(/^\d{10}$/, 'Account number must be 10 digits')
});

export const verifyIdentitySchema = z.object({
    type: z.enum(['BVN', 'NIN']),
    idNumber: z.string().regex(/^\d{11}$/, 'BVN/NIN must be 11 digits')
});

/**
 * Progressive Vendor Onboarding (15-Second Flow / Bank Account Name Enquiry)
 */
export async function onboardVendor(req: Request, res: Response) {
    const parsed = onboardVendorSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Validation failed', errors: parsed.error.issues });
    }

    const userId = req.user?.id;
    if (!userId) {
        return res.status(401).json({ status: 'ERROR', message: 'Unauthorized' });
    }

    try {
        const result = await VendorProvider.resolveAndRegisterPayout(userId, parsed.data);
        return res.status(200).json({
            status: 'OK',
            message: 'Vendor payout account verified and pre-registered.',
            data: result
        });
    } catch (error: any) {
        console.error('[Vendor Onboard Error]:', error);
        return res.status(502).json({ status: 'ERROR', message: error.message || 'Failed to verify bank account.' });
    }
}

/**
 * Tiered BVN/NIN Identity Verification for High-Value Deals (>= 50,000 NGN or Hostels)
 */
export async function verifyVendorIdentity(req: Request, res: Response) {
    const parsed = verifyIdentitySchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Validation failed', errors: parsed.error.issues });
    }

    if (!req.user?.id) {
        return res.status(401).json({ status: 'ERROR', message: 'Unauthorized' });
    }

    try {
        const updated = await VendorProvider.upgradeIdentityVerification(req.user.id, parsed.data.type, parsed.data.idNumber);
        return res.status(200).json({
            status: 'OK',
            message: `${parsed.data.type} verification completed.`,
            data: updated
        });
    } catch (error: any) {
        return res.status(400).json({ status: 'ERROR', message: error.message });
    }
}

/**
 * Public Vendor Trust Score & Reputation Lookup
 */
export async function getVendorTrust(req: Request, res: Response) {
    const vendorCode = String(req.params.vendorCode);
    try {
        const vendor = await prisma.vendorProfile.findUnique({
            where: { vendorCode },
            select: {
                vendorCode: true,
                businessName: true,
                socialHandle: true,
                verificationLevel: true,
                completedDeals: true,
                disputedDeals: true,
                accountRotationCount: true,
                trustScore: true
            }
        });

        if (!vendor) {
            return res.status(404).json({ status: 'ERROR', message: 'Vendor not found' });
        }

        return res.status(200).json({
            status: 'OK',
            data: {
                ...vendor,
                waMeLink: VendorProvider.buildWaMeLink(vendor.vendorCode),
                accountRotationWarning: vendor.accountRotationCount >= 3
            }
        });
    } catch {
        return res.status(500).json({ status: 'ERROR', message: 'Failed to retrieve vendor trust profile.' });
    }
}

/**
 * 1-Tap Magic Link Order Board (Handles 30-100+ concurrent orders at rush hour)
 */
export async function getMagicOrderBoard(req: Request, res: Response) {
    const token = String(req.params.token);
    try {
        const vendor = await prisma.vendorProfile.findUnique({
            where: { magicBoardToken: token },
            include: { user: { select: { username: true } } }
        });

        if (!vendor) {
            return res.status(404).json({ status: 'ERROR', message: 'Invalid or expired magic board link.' });
        }

        const baseDeals = await prisma.escrowDeal.findMany({
            where: { sellerPhone: vendor.phone },
            orderBy: { createdAt: 'desc' },
            take: 100,
            select: {
                id: true,
                orderTag: true,
                reference: true,
                itemTitle: true,
                buyerPhone: true,
                itemAmount: true,
                platformFee: true,
                status: true,
                autoReleaseAt: true,
                createdAt: true,
                dispatchedAt: true,
                riderArrivedAt: true,
                settledAt: true,
                releasedAt: true
            }
        });

        // Load payout lifecycle details separately so the board still renders
        // if the running Prisma client has not been regenerated for the latest
        // schema yet.
        let payoutById = new Map<string, {
            payoutStatus: string | null;
            payoutReceiptNumber: string | null;
            payoutCompletedAt: Date | null;
        }>();
        if (baseDeals.length > 0) {
            try {
                const payoutRows = await prisma.escrowDeal.findMany({
                    where: { id: { in: baseDeals.map(deal => deal.id) } },
                    select: {
                        id: true,
                        payoutStatus: true,
                        payoutReceiptNumber: true,
                        payoutCompletedAt: true
                    }
                });
                payoutById = new Map(payoutRows.map(row => [row.id, {
                    payoutStatus: row.payoutStatus ?? null,
                    payoutReceiptNumber: row.payoutReceiptNumber ?? null,
                    payoutCompletedAt: row.payoutCompletedAt ?? null
                }]));
            } catch (error) {
                console.error('[Vendor Board] Payout details unavailable:', error);
            }
        }

        const deals = baseDeals.map(deal => ({
            ...deal,
            payoutStatus: payoutById.get(deal.id)?.payoutStatus ?? null,
            payoutReceiptNumber: payoutById.get(deal.id)?.payoutReceiptNumber ?? null,
            payoutCompletedAt: payoutById.get(deal.id)?.payoutCompletedAt ?? null
        }));

        const columns = {
            paidReadyToPack: deals.filter(d => d.status === 'SETTLED_LOCKED'),
            dispatched: deals.filter(d => d.status === 'DISPATCHED'),
            payoutPending: deals.filter(d => d.status === 'RELEASE_PENDING'),
            settled: deals.filter(d => d.status === 'RELEASED')
        };

        return res.status(200).json({
            status: 'OK',
            data: {
                vendor: {
                    businessName: vendor.businessName,
                    vendorCode: vendor.vendorCode,
                    username: vendor.user.username,
                    trustScore: vendor.trustScore,
                    waMeLink: VendorProvider.buildWaMeLink(`@${vendor.user.username}`)
                },
                columns
            }
        });
    } catch (error: any) {
        console.error('[Vendor Board Error]:', error);
        return res.status(500).json({ status: 'ERROR', message: 'Failed to load order board.' });
    }
}

/**
 * 1-Tap Dispatch from Magic Link Order Board (no login needed, scoped to vendor's magicBoardToken)
 */
export async function boardDispatchOrder(req: Request, res: Response) {
    const token = String(req.params.token);
    const reference = String(req.params.reference);

    try {
        const vendor = await prisma.vendorProfile.findUnique({ where: { magicBoardToken: token } });
        if (!vendor) return res.status(404).json({ status: 'ERROR', message: 'Invalid magic board token.' });

        const dealCheck = await prisma.escrowDeal.findUnique({ where: { reference } });
        if (!dealCheck || dealCheck.sellerPhone !== vendor.phone) {
            return res.status(404).json({ status: 'ERROR', message: 'Order not found for this vendor.' });
        }

        const { deal, riderDeliveryCode, windowHours } = await DisputeProvider.markDispatched(reference);
        const deadlineStr = deal.autoReleaseAt
            ? deal.autoReleaseAt.toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' })
            : `in ${windowHours}h`;

        await WhatsAppService.sendInteractiveCard(
            deal.buyerPhone,
            `🚚 *${deal.orderTag}* (${deal.itemTitle}) is on the way!\n\n` +
                `⏱️ *Auto-Release Timer (${windowHours}h):* If you do not open a dispute with photo proof before *${deadlineStr}*, ₦${Number(deal.itemAmount).toLocaleString()} auto-releases to the seller.\n\n` +
                `Once inspected, reply with your *4-digit Release PIN* to pay immediately.`
        ).catch(() => null);

        return res.status(200).json({
            status: 'OK',
            message: `${deal.orderTag} marked DISPATCHED.`,
            data: { deal, riderDeliveryCode, windowHours }
        });
    } catch (error: any) {
        return res.status(400).json({ status: 'ERROR', message: error.message });
    }
}

/**
 * 1-Tap Rider Arrived from Magic Link Order Board
 */
export async function boardRiderArrived(req: Request, res: Response) {
    const token = String(req.params.token);
    const reference = String(req.params.reference);

    try {
        const vendor = await prisma.vendorProfile.findUnique({ where: { magicBoardToken: token } });
        if (!vendor) return res.status(404).json({ status: 'ERROR', message: 'Invalid magic board token.' });

        const dealCheck = await prisma.escrowDeal.findUnique({ where: { reference } });
        if (!dealCheck || dealCheck.sellerPhone !== vendor.phone) {
            return res.status(404).json({ status: 'ERROR', message: 'Order not found for this vendor.' });
        }

        const deal = await DisputeProvider.recordRiderArrival(reference);
        await WhatsAppService.sendInteractiveCard(
            deal.buyerPhone,
            `📍 Your rider has arrived with *${deal.orderTag}* (${deal.itemTitle}). Please meet the rider and reply with your *4-digit Release PIN* after inspection.`
        ).catch(() => null);

        return res.status(200).json({ status: 'OK', message: 'Rider arrival logged.', data: deal });
    } catch (error: any) {
        return res.status(400).json({ status: 'ERROR', message: error.message });
    }
}
