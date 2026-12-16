import prisma from '@/lib/prisma';
import { logger } from '@/lib/logger';
import { WhatsAppService } from '@/services/whatsappService';

/**
 * Vendor order notifications.
 *
 * Every notification is claimed atomically in the deal's metadata before it is
 * sent. That keeps repeated webhook deliveries, client retries and concurrent
 * workers from spamming a vendor with the same order more than once.
 */

export type VendorNoticeKind = 'ORDER_RECEIVED' | 'PAYMENT_RECEIVED';

const NOTICE_METADATA_KEYS: Record<VendorNoticeKind, string> = {
    ORDER_RECEIVED: 'vendorOrderNotifiedAt',
    PAYMENT_RECEIVED: 'vendorPaymentNotifiedAt'
};

export interface VendorNoticeDeal {
    id: string;
    reference: string;
    orderTag: string;
    sellerPhone: string;
    buyerPhone: string;
    itemTitle: string;
    itemAmount: unknown;
    deliveryFee?: unknown;
    totalAmount?: unknown;
}

async function claimVendorNotice(
    dealId: string,
    kind: VendorNoticeKind,
    claimedAt: Date
): Promise<boolean> {
    const metadataKey = NOTICE_METADATA_KEYS[kind];
    const rows = await prisma.$queryRaw<Array<{ id: string }>>`
        UPDATE "EscrowDeal"
        SET metadata = jsonb_set(
            CASE WHEN jsonb_typeof(metadata) = 'object' THEN metadata ELSE '{}'::jsonb END,
            ARRAY[${metadataKey}]::text[],
            to_jsonb(${claimedAt.toISOString()}::text),
            true
        )
        WHERE id = ${dealId}
          AND COALESCE(metadata->>(${metadataKey}::text), '') = ''
        RETURNING id
    `;
    return rows.length > 0;
}

/**
 * Notify a vendor that a new order has been opened for them (payment pending).
 * At most one such alert is ever sent per deal.
 */
export async function notifyVendorOrderReceived(
    deal: VendorNoticeDeal,
    to?: string
): Promise<boolean> {
    const recipient = to || deal.sellerPhone;
    if (!recipient) return false;

    try {
        const claimed = await claimVendorNotice(deal.id, 'ORDER_RECEIVED', new Date());
        if (!claimed) return false;

        const payout = Number(deal.itemAmount) + Number(deal.deliveryFee || 0);
        await WhatsAppService.sendInteractiveCard(
            recipient,
            `🛎️ *New Order Received: ${deal.orderTag}*\n` +
                `Item: *${deal.itemTitle}*\n` +
                `Buyer: ${deal.buyerPhone}\n` +
                `Your payout: ₦${payout.toLocaleString()}\n\n` +
                `⏳ Waiting for the buyer's payment. We'll alert you again when funds are verified & locked in escrow.`
        );
        return true;
    } catch (error: any) {
        logger.warn('Vendor order-received notification failed', {
            dealReference: deal.reference,
            error: error?.message
        });
        return false;
    }
}

/**
 * Notify a vendor that payment for the order has settled into escrow and the
 * item is safe to dispatch. At most one such alert is ever sent per deal.
 */
export async function notifyVendorPaymentReceived(
    deal: VendorNoticeDeal,
    to?: string
): Promise<boolean> {
    const recipient = to || deal.sellerPhone;
    if (!recipient) return false;

    try {
        const claimed = await claimVendorNotice(deal.id, 'PAYMENT_RECEIVED', new Date());
        if (!claimed) return false;

        const payout = Number(deal.itemAmount) + Number(deal.deliveryFee || 0);
        await WhatsAppService.sendInteractiveCard(
            recipient,
            `🛎️ *Order Received & Paid: ${deal.orderTag}*\n` +
                `Item: *${deal.itemTitle}*\n` +
                `Buyer: ${deal.buyerPhone}\n` +
                `Escrow locked (your payout): ₦${payout.toLocaleString()}\n\n` +
                `✅ Funds Verified & Locked — Safe to Dispatch.`,
            [{ id: `DISPATCH_${deal.reference}`, title: `Mark ${deal.orderTag} Sent` }]
        );
        return true;
    } catch (error: any) {
        logger.warn('Vendor payment-received notification failed', {
            dealReference: deal.reference,
            error: error?.message
        });
        return false;
    }
}
