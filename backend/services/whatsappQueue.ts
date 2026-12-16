import crypto from 'crypto';
import { Queue, Worker } from 'bullmq';
import prisma from '@/lib/prisma';
import { logger } from '@/lib/logger';
import { generateRef } from '@/lib/crypto';
import { buildWebUrl, createLoginLink, LOGIN_LINK_TTL_MINUTES, phoneVariants } from '@/lib/magicLink';
import { acquireIdempotencyLock } from '@/lib/redis';
import { ForensicsProvider } from '@/services/forensicsProvider';
import { EscrowProvider } from '@/services/escrowProvider';
import { DisputeProvider } from '@/services/disputeProvider';
import { VendorProvider } from '@/services/vendorProvider';
import { WhatsAppService, ListSection } from '@/services/whatsappService';
import { notifyVendorOrderReceived } from '@/services/orderNotificationService';
import {
    getBotSession,
    setBotSession,
    clearBotSession,
    resolveBankFromText,
    normalizeNgPhone
} from '@/services/whatsappSession';

const QUEUE_NAME = 'secureship-whatsapp-events';
const RESERVED_USERNAMES = new Set([
    'admin', 'superadmin', 'secureship', 'support', 'help', 'root', 'system',
    'staff', 'moderator', 'paystack', 'monnify', 'flutterwave', 'nelfund', 'cbn'
]);

const MAIN_MENU_TEXT =
    `🛡️ *SecureShip — Safe WhatsApp Escrow & Scam Shield*\n\n` +
    `Reply with a number:\n` +
    `*1.* 🔍 Check a Seller, Link or Receipt\n` +
    `*2.* 🔒 Buy Safely (Lock Money in Escrow)\n` +
    `*3.* 🏪 Sell & Get Paid (30-Sec Setup / My Links)\n` +
    `*4.* 🔗 Create a Product Payment Link\n` +
    `*5.* 📦 My Orders & Deliveries\n` +
    `*6.* 🔐 Set or Change My 4-Digit Release PIN\n` +
    `*7.* 💻 Open My Web Dashboard`;

function getRedisConnectionConfig() {
    const url = new URL(process.env.REDIS_URL || 'redis://localhost:6379');
    return {
        host: url.hostname,
        port: Number(url.port || 6379),
        username: url.username || undefined,
        password: url.password || undefined,
        ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
        maxRetriesPerRequest: null as null
    };
}

let whatsappQueue: Queue | null = null;
let redisAvailable: boolean | null = null;

export function getWhatsAppQueue(): Queue {
    if (!whatsappQueue) {
        whatsappQueue = new Queue(QUEUE_NAME, { connection: getRedisConnectionConfig() });
    }
    return whatsappQueue;
}

async function isRedisReachable(): Promise<boolean> {
    if (redisAvailable !== null) return redisAvailable;
    const net = await import('net');
    const cfg = getRedisConnectionConfig();
    redisAvailable = await new Promise<boolean>((resolve) => {
        const socket = net.createConnection({ host: cfg.host, port: cfg.port, timeout: 3000 });
        socket.once('connect', () => {
            socket.destroy();
            resolve(true);
        });
        socket.once('error', () => {
            socket.destroy();
            resolve(false);
        });
        socket.once('timeout', () => {
            socket.destroy();
            resolve(false);
        });
    });
    return redisAvailable;
}

export async function enqueueWhatsAppEvent(payload: any): Promise<void> {
    const ok = await isRedisReachable();
    if (!ok) {
        await processWhatsAppPayload(payload);
        return;
    }

    try {
        const queue = getWhatsAppQueue();
        await queue.add('inbound-message', payload, {
            removeOnComplete: 500,
            removeOnFail: 200,
            attempts: 3,
            backoff: { type: 'exponential', delay: 1000 }
        });
    } catch (error: any) {
        logger.warn('Redis/BullMQ unavailable; processing WhatsApp event inline', { error: error.message });
        await processWhatsAppPayload(payload);
    }
}

const recentInboundMessageIds = new Map<string, number>();
const INBOUND_MESSAGE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * WhatsApp (and Meta webhook retries) can deliver the same inbound message
 * more than once. Claim each message id once so a retry cannot open duplicate
 * orders or spam vendors with repeated order alerts.
 */
async function claimInboundMessage(messageId: string): Promise<boolean> {
    const id = messageId.trim();
    if (!id) return true;

    const now = Date.now();
    const seenAt = recentInboundMessageIds.get(id);
    if (seenAt && now - seenAt < INBOUND_MESSAGE_TTL_MS) return false;

    recentInboundMessageIds.set(id, now);
    if (recentInboundMessageIds.size > 5000) {
        for (const [key, timestamp] of recentInboundMessageIds) {
            if (now - timestamp >= INBOUND_MESSAGE_TTL_MS) recentInboundMessageIds.delete(key);
        }
        while (recentInboundMessageIds.size > 5000) {
            const oldest = recentInboundMessageIds.keys().next().value;
            if (oldest === undefined) break;
            recentInboundMessageIds.delete(oldest);
        }
    }

    try {
        const acquired = await acquireIdempotencyLock(`wa_inbound:${id}`, 86400);
        if (!acquired) return false;
    } catch {
        // The in-memory guard above still protects this process when Redis is down.
    }
    return true;
}

async function buildPinSetupLink(phone: string): Promise<string> {
    const normalizedPhone = normalizeNgPhone(phone);
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
    await prisma.pinSetupToken.create({
        data: {
            tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
            phone: normalizedPhone,
            expiresAt
        }
    });
    return `${buildWebUrl('/pin/setup')}#token=${encodeURIComponent(token)}`;
}

async function sendMainMenu(replyTo: string, userKey: string) {
    await clearBotSession(userKey);
    await WhatsAppService.sendInteractiveCard(replyTo, MAIN_MENU_TEXT);
}

async function startNewUserOnboarding(replyTo: string, userKey: string) {
    await setBotSession(userKey, 'ONBOARD_NAME', {});
    await WhatsAppService.sendInteractiveCard(
        replyTo,
        `👋 *Welcome to SecureShip!*\n\n` +
            `Let's set up your account in 30 seconds.\n` +
            `What is your *Business Name* (or your full name)?\n\n` +
            `_(Reply *0* to cancel and see the main menu.)_`
    );
}

function buyerReleaseMessage(orderTag: string, status: string, receiptNumber?: string | null): string {
    const receipt = receiptNumber ? `\nNRS Receipt: ${receiptNumber}` : '';
    if (status === 'SUCCESS') {
        return `✅ *Payout Released for ${orderTag}!*${receipt}`;
    }
    if (status === 'PENDING' || status === 'PROCESSING') {
        return `✅ *Release approved for ${orderTag}.*\nThe bank transfer is processing. You will be notified when it confirms.${receipt}`;
    }
    return `⚠️ *Release approved for ${orderTag}*, but the seller payout needs attention. Our team will review it.${receipt}`;
}

function sellerReleaseMessage(
    orderTag: string,
    amount: number,
    status: string,
    receiptNumber?: string | null
): string {
    const receipt = receiptNumber ? `\nReceipt: ${receiptNumber}` : '';
    if (status === 'SUCCESS') {
        return `💰 *${orderTag} payout sent!*\n₦${amount.toLocaleString()} has been sent to your bank account.${receipt}`;
    }
    if (status === 'PENDING' || status === 'PROCESSING') {
        return `⏳ *${orderTag} release approved.*\n₦${amount.toLocaleString()} is being transferred to your bank account. You will be notified when the bank confirms it.${receipt}`;
    }
    return `⚠️ *${orderTag} release approved*, but the payout could not be sent yet. Please check your payout bank details or contact support.${receipt}`;
}

function collectSenderVariants(from: string, waId?: string): string[] {
    const variants = new Set<string>();
    for (const id of [from, waId]) {
        if (!id) continue;
        for (const variant of phoneVariants(id)) variants.add(variant);
        const normalized = normalizeNgPhone(id);
        if (normalized) variants.add(normalized);
    }
    return Array.from(variants).filter(Boolean);
}

async function findVendorBySender(from: string, waId?: string) {
    const variants = collectSenderVariants(from, waId);
    if (!variants.length) return null;
    return prisma.vendorProfile.findFirst({
        where: {
            OR: [
                { phone: { in: variants } },
                { user: { OR: [{ phone: { in: variants } }, { whatsappId: { in: variants } }] } }
            ]
        },
        include: { user: { select: { username: true } } }
    });
}

async function isNewSender(from: string, waId?: string): Promise<boolean> {
    const variants = collectSenderVariants(from, waId);
    if (!variants.length) return true;
    const [user, pastDeal] = await Promise.all([
        prisma.user.findFirst({
            where: {
                OR: [
                    { phone: { in: variants } },
                    { whatsappId: { in: variants } }
                ]
            },
            select: { id: true }
        }),
        prisma.escrowDeal.findFirst({
            where: {
                OR: [
                    { buyerPhone: { in: variants } },
                    { sellerPhone: { in: variants } }
                ]
            },
            select: { id: true }
        })
    ]);
    if (user || pastDeal) return false;
    return !(await findVendorBySender(from, waId));
}

async function handleOrdersMenu(phone: string, replyTo: string, userKey: string, waId?: string) {
    const variants = collectSenderVariants(phone, waId);
    const vendor = await findVendorBySender(phone, waId);
    if (vendor?.phone && !variants.includes(vendor.phone)) variants.push(vendor.phone);
    const [sellerDeals, buyerDeals] = await Promise.all([
        prisma.escrowDeal.findMany({
            where: { sellerPhone: { in: variants } },
            orderBy: { createdAt: 'desc' },
            take: 25
        }),
        prisma.escrowDeal.findMany({
            where: { buyerPhone: { in: variants }, status: { in: ['PENDING_FUNDING', 'PARTIALLY_FUNDED', 'SETTLED_LOCKED', 'DISPATCHED', 'RELEASE_PENDING', 'REFUND_PENDING'] } },
            orderBy: { createdAt: 'desc' },
            take: 10
        })
    ]);

    if (!sellerDeals.length && !buyerDeals.length) {
        await WhatsAppService.sendInteractiveCard(
            replyTo,
            `📦 *My Orders*\nYou have no active SecureShip orders yet.\n\nReply *2* to buy safely, *3* to get your Seller Link, or *4* to create a Product Payment Link.`
        );
        return;
    }

    const paid = sellerDeals.filter((d) => d.status === 'SETTLED_LOCKED');
    const dispatched = sellerDeals.filter((d) => d.status === 'DISPATCHED');
    const payoutPending = sellerDeals.filter((d) => d.status === 'RELEASE_PENDING');
    const completed = sellerDeals.filter((d) => d.status === 'RELEASED');
    const refundPending = buyerDeals.filter((d) => d.status === 'REFUND_PENDING');

    const sections: ListSection[] = [];
    const actionMap: string[] = [];

    if (paid.length) {
        sections.push({
            title: `Selling - Paid (${paid.length})`,
            rows: paid.slice(0, 10).map((d) => {
                const actionId = `DISPATCH_${d.reference}`;
                actionMap.push(actionId);
                return {
                    id: actionId,
                    title: `${d.orderTag} - NGN ${d.itemAmount}`,
                    description: `${d.itemTitle} | Buyer: ${d.buyerPhone} (Reply # to Mark Sent)`
                };
            })
        });
    }

    if (dispatched.length) {
        sections.push({
            title: `Selling - Out (${dispatched.length})`,
            rows: dispatched.slice(0, 10).map((d) => {
                const actionId = `ARRIVED_${d.reference}`;
                actionMap.push(actionId);
                return {
                    id: actionId,
                    title: `${d.orderTag} - NGN ${d.itemAmount}`,
                    description: `${d.itemTitle} | Reply # if rider arrived`
                };
            })
        });
    }

    if (payoutPending.length) {
        sections.push({
            title: `Selling - Payout Processing (${payoutPending.length})`,
            rows: payoutPending.slice(0, 10).map((d) => ({
                id: `VIEW_${d.reference}`,
                title: `${d.orderTag} - PAYOUT PENDING`,
                description: `${d.itemTitle} | ₦${Number(d.itemAmount).toLocaleString()} being transferred`
            }))
        });
    }

    if (refundPending.length) {
        sections.push({
            title: `Buying - Refund Processing (${refundPending.length})`,
            rows: refundPending.slice(0, 5).map((d) => ({
                id: `VIEW_${d.reference}`,
                title: `${d.orderTag} - REFUND PENDING`,
                description: `${d.itemTitle} | ₦${Number(d.refundAmount ?? d.totalAmount).toLocaleString()} being returned`
            }))
        });
    }

    if (buyerDeals.length) {
        sections.push({
            title: `Buying - Active (${buyerDeals.length})`,
            rows: buyerDeals.slice(0, 5).map((d) => ({
                id: `VIEW_${d.reference}`,
                title: `${d.orderTag} [${d.status}]`,
                description: `${d.itemTitle} — ₦${d.totalAmount} (Seller: ${d.sellerPhone})`
            }))
        });
    }

    if (completed.length) {
        sections.push({
            title: `Completed (${completed.length})`,
            rows: completed.slice(0, 5).map((d) => ({
                id: `VIEW_${d.reference}`,
                title: `${d.orderTag} - RELEASED`,
                description: `${d.itemTitle} (NGN ${d.itemAmount})`
            }))
        });
    }

    if (actionMap.length > 0) {
        await setBotSession(userKey, 'MENU_LIST', { actionMap });
    }

    const magicLink = vendor?.magicBoardToken
        ? buildWebUrl(`/v/${vendor.magicBoardToken}`)
        : 'Reply *3* to activate your 1-Tap Magic Board';

    await WhatsAppService.sendInteractiveList(
        replyTo,
        'SecureShip My Orders',
        `Selling: ${paid.length} Paid | ${dispatched.length} Dispatched | ${completed.length} Completed.\nBuying: ${buyerDeals.length} Active.\n1-Tap Order Board: ${magicLink}`,
        'View Orders',
        sections,
        'Reply with a number to update status, or 0 for Menu'
    );
}

async function createAndNotifyEscrow(
    buyerPhone: string,
    sellerInput: string,
    itemTitle: string,
    itemAmount: number,
    buyerReplyJid: string
) {
    // Resolve seller by @username, vendorCode, or phone
    const cleanInput = sellerInput.trim().replace(/^@/, '');
    const normalizedInput = normalizeNgPhone(cleanInput);
    const vendorByHandle = await prisma.vendorProfile.findFirst({
        where: {
            OR: [
                { phone: normalizedInput },
                { vendorCode: cleanInput.toUpperCase() },
                { user: { username: cleanInput.toLowerCase() } }
            ]
        },
        include: { user: { select: { username: true } } }
    });

    const sellerPhone = vendorByHandle?.phone || normalizedInput;
    const normBuyerPhone = normalizeNgPhone(buyerPhone);
    const scamCheck = await ForensicsProvider.checkCrowdLedger('PHONE', sellerPhone);
    if (scamCheck.flagged) {
        await WhatsAppService.sendInteractiveCard(
            buyerReplyJid,
            `🚨 *DANGER: Seller Flagged!*\n${sellerPhone} has ${scamCheck.report?.reportCount} fraud report(s) on SecureShip (${scamCheck.report?.reason}).\n\nDo NOT transfer funds. Reply *0* for Main Menu.`
        );
        return;
    }

    const platformFee = EscrowProvider.calculatePlatformFee(itemAmount);
    const totalAmount = itemAmount + platformFee;
    const reference = generateRef('ESC');
    const orderTag = EscrowProvider.generateOrderTag();

    const created = await prisma.escrowDeal.create({
        data: {
            reference,
            orderTag,
            buyerPhone: normBuyerPhone,
            sellerPhone,
            sellerId: vendorByHandle?.userId,
            itemTitle,
            category: EscrowProvider.inferCategory(itemTitle),
            status: vendorByHandle ? 'VENDOR_CONFIRMED' : 'INITIATED',
            itemAmount,
            deliveryFee: 0,
            platformFee,
            totalAmount,
            metadata: {
                buyerReplyJid,
                buyerWaId: buyerPhone
            }
        }
    });

    if (vendorByHandle) {
        await finalizeAndSendPaymentAccount(created.id, sellerPhone, buyerReplyJid);
        return;
    }

    await WhatsAppService.sendInteractiveCard(
        buyerReplyJid,
        `⏳ *Order Request Sent: ${created.orderTag}*\n` +
            `Item: *${itemTitle}*\n` +
            `Your Price: *₦${itemAmount.toLocaleString()}* (+ ₦${platformFee.toLocaleString()} fee)\n` +
            `Seller: ${sellerPhone}\n\n` +
            `Waiting for the seller to confirm the price & availability. As soon as they accept, we'll send your Single-Use Payment Account.`
    );

    let sellerAlert: { messageId?: string; simulated?: boolean } | null = null;
    if (WhatsAppService.hasSellerOnboardingTemplate()) {
        // Meta business-initiated template is the single alert for new sellers.
        await WhatsAppService.sendSellerOnboardingTemplate(
            sellerPhone,
            normBuyerPhone,
            itemTitle,
            itemAmount
        ).catch(() => null);
    } else {
        sellerAlert = await WhatsAppService.sendInteractiveCard(
            sellerPhone,
            `🛎️ *New Order Received: ${created.orderTag} | PRICE CONFIRMATION*\n` +
                `Item: *${itemTitle}*\n` +
                `Buyer (${normBuyerPhone}) wants to pay: *₦${itemAmount.toLocaleString()}*\n\n` +
                `Swipe-reply to this message:\n` +
                `• *accept* — confirm ₦${itemAmount.toLocaleString()} & send buyer payment account\n` +
                `• Or reply \`PRICE 45000\` to counter-offer\n` +
                `• *decline* — cancel this order\n\n` +
                `💡 New seller? Reply *3* or tap to link your payout bank in 30s:\n${VendorProvider.buildSellerOnboardingLink()}`
        ).catch(() => null);
    }

    if (sellerAlert?.messageId) {
        await prisma.escrowDeal.update({
            where: { id: created.id },
            data: { whatsappContextId: sellerAlert.messageId }
        });
    }
}

function sameRecipient(a?: string, b?: string): boolean {
    const da = String(a || '').replace(/\D/g, '');
    const db = String(b || '').replace(/\D/g, '');
    return Boolean(da && db && da === db);
}

function getBuyerReplyTarget(deal: any): string {
    const metadata = deal?.metadata;
    if (
        metadata &&
        typeof metadata === 'object' &&
        typeof metadata.buyerReplyJid === 'string' &&
        metadata.buyerReplyJid
    ) {
        return metadata.buyerReplyJid;
    }
    return String(deal?.buyerPhone || '');
}

async function finalizeAndSendPaymentAccount(
    dealId: string,
    sellerReplyTo: string,
    buyerReplyTo?: string
) {
    const deal = await prisma.escrowDeal.findUnique({ where: { id: dealId } });
    const buyerTarget = buyerReplyTo || getBuyerReplyTarget(deal) || sellerReplyTo;
    let provisioned: any;
    try {
        provisioned = await EscrowProvider.provisionVirtualAccount(dealId);
    } catch (err: any) {
        await prisma.escrowDeal.update({ where: { id: dealId }, data: { status: 'CANCELLED' } });
        await WhatsAppService.sendInteractiveCard(
            buyerTarget,
            `❌ *Could not generate payment account:* ${err.message}`
        );
        if (sellerReplyTo && !sameRecipient(sellerReplyTo, buyerTarget)) {
            await WhatsAppService.sendInteractiveCard(
                sellerReplyTo,
                `❌ *Could not generate payment account for ${deal?.orderTag || 'this order'}:* ${err.message}`
            );
        }
        return;
    }

    await WhatsAppService.sendInteractiveCard(
        buyerTarget,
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
    );

    if (sellerReplyTo && !sameRecipient(sellerReplyTo, buyerTarget)) {
        await notifyVendorOrderReceived(
            {
                ...provisioned,
                sellerPhone: provisioned.sellerPhone || sellerReplyTo
            },
            sellerReplyTo
        );
    }
}

async function handleActionId(actionId: string, from: string, replyTo: string) {
    if (actionId.startsWith('CANCEL_REFUND_')) {
        const ref = actionId.replace('CANCEL_REFUND_', '');
        try {
            const res = await EscrowProvider.cancelUnshippedDeal(ref, 'Seller missed 48-hour dispatch SLA');
            await WhatsAppService.sendInteractiveCard(
                replyTo,
                res.refund.status === 'SUCCESS'
                    ? `✅ *${res.deal.orderTag} refunded.* ₦${res.refundAmount.toLocaleString()} has been returned to your payment method.`
                    : `✅ *Refund approved for ${res.deal.orderTag}.* ₦${res.refundAmount.toLocaleString()} is being returned to your payment method. You will be notified when the bank confirms it.`
            );
            await WhatsAppService.sendInteractiveCard(
                res.deal.sellerPhone,
                `❌ *${res.deal.orderTag} cancelled.* The seller missed the 48-hour dispatch deadline.`
            );
        } catch (err: any) {
            await WhatsAppService.sendInteractiveCard(replyTo, `Could not process refund: ${err.message}`);
        }
        return;
    }

    if (actionId.startsWith('DISPATCH_')) {
        const ref = actionId.replace('DISPATCH_', '');
        try {
            const { deal, riderDeliveryCode, windowHours } = await DisputeProvider.markDispatched(ref);
            const deadlineStr = deal.autoReleaseAt
                ? deal.autoReleaseAt.toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' })
                : `in ${windowHours}h`;

            await WhatsAppService.sendInteractiveCard(
                replyTo,
                `🚚 *${deal.orderTag}* marked *DISPATCHED*.\n` +
                    `🔑 *Rider Delivery Code:* \`${riderDeliveryCode}\`\n` +
                    `Give this code to your rider. When dropped off, rider sends:\n` +
                    `\`DELIVERED ${deal.orderTag} ${riderDeliveryCode}\`\n\n` +
                    `⏱️ Auto-Release Timer: *${windowHours} hours* (${deadlineStr}). If buyer does not dispute with proof before then, funds release automatically.`
            );
            await WhatsAppService.sendInteractiveCard(
                getBuyerReplyTarget(deal),
                `🚚 *${deal.orderTag}* (${deal.itemTitle}) is on the way!\n\n` +
                    `⏱️ *Auto-Release Timer (${windowHours}h):* If you do not open a dispute with photo proof before *${deadlineStr}*, ₦${Number(deal.itemAmount).toLocaleString()} auto-releases to the seller.\n\n` +
                    `Once inspected, reply with your *4-digit Release PIN* to pay immediately.`,
                [{ id: `DISPUTE_${deal.reference}`, title: 'Raise Dispute' }]
            );
        } catch (err: any) {
            await WhatsAppService.sendInteractiveCard(replyTo, `Could not mark dispatched: ${err.message}`);
        }
        return;
    }

    if (actionId.startsWith('ARRIVED_')) {
        const ref = actionId.replace('ARRIVED_', '');
        try {
            const deal = await DisputeProvider.recordRiderArrival(ref);
            await WhatsAppService.sendInteractiveCard(
                replyTo,
                `📍 Rider arrival logged for *${deal.orderTag}*. 2-hour buyer-ghosting protection is active.`
            );
        } catch (err: any) {
            await WhatsAppService.sendInteractiveCard(replyTo, `Error: ${err.message}`);
        }
        return;
    }

    if (actionId.startsWith('DISPUTE_')) {
        const ref = actionId.replace('DISPUTE_', '');
        try {
            const res = await DisputeProvider.openDispute(ref, from, 'Buyer raised dispute via WhatsApp');
            await WhatsAppService.sendInteractiveCard(
                replyTo,
                `⚠️ *Dispute Opened for ${res.deal.orderTag}* — Funds are temporarily frozen.\n\n` +
                    `📸 *REQUIRED WITHIN 24 HOURS:* Send a clear *photo or video* of what you received (wrong/damaged item or empty box).\n` +
                    `⏳ If no proof is sent in 24 hours, funds auto-release to the seller.\n\n` +
                    `Return PIN: *${res.returnPin}*`
            );
        } catch (err: any) {
            await WhatsAppService.sendInteractiveCard(replyTo, `Dispute failed: ${err.message}`);
        }
    }
}

export async function processWhatsAppPayload(payload: any): Promise<void> {
    const entries = payload?.entry || [];
    for (const entry of entries) {
        for (const change of entry?.changes || []) {
            const messages = change?.value?.messages || [];
            for (const msg of messages) {
                const rawFrom = String(msg.from || '');
                const from = normalizeNgPhone(rawFrom) || rawFrom;
                const rawWaId = String(msg.waId || '');
                const waId = normalizeNgPhone(rawWaId) || rawWaId;
                const replyTo = String(msg.replyJid || rawFrom);
                const userKey = waId || from || replyTo;
                const senderVariants = collectSenderVariants(from, waId);
                const contextId = msg.context?.id as string | undefined;
                const inboundMessageId = String(msg.id?._serialized || msg.id || '').trim();
                if (inboundMessageId && !(await claimInboundMessage(inboundMessageId))) {
                    logger.info('Skipping duplicate inbound WhatsApp message', { messageId: inboundMessageId });
                    continue;
                }
                const interactiveId = msg.interactive?.button_reply?.id || msg.interactive?.list_reply?.id || '';
                const textBody: string = (msg.text?.body || interactiveId || '').trim();

                try {
                const session = await getBotSession(userKey);

                // 0. Global Reset / Menu Commands
                if (/^(menu|cancel|back|0)$/i.test(textBody)) {
                    await sendMainMenu(replyTo, userKey);
                    continue;
                }

                if (/^(hi|hello|hey|start)$/i.test(textBody)) {
                    if (session.step === 'IDLE' && (await isNewSender(from, waId))) {
                        await startNewUserOnboarding(replyTo, userKey);
                    } else {
                        await sendMainMenu(replyTo, userKey);
                    }
                    continue;
                }

                // 1. Direct Button / List Action IDs
                if (interactiveId && /^(DISPATCH_|ARRIVED_|DISPUTE_|CANCEL_REFUND_)/.test(interactiveId)) {
                    await handleActionId(interactiveId, from, replyTo);
                    continue;
                }

                // 2. Quoted order replies: only explicit, unambiguous order actions are allowed.
                if (contextId && !msg.wwebMedia?.base64 && msg.type !== 'image') {
                    const deal = await prisma.escrowDeal.findFirst({ where: { whatsappContextId: contextId } });
                    if (deal) {
                        const activeSession = await getBotSession(userKey);
                        const isExplicitOrderAction = /^(accept|yes|decline|no|sent|dispatched|arrived)$/i.test(textBody);
                        const explicitPriceMatch = textBody.match(/^PRICE\s+(\d[\d,]{2,9})$/i);

                        if (activeSession.step !== 'IDLE' && !isExplicitOrderAction && !explicitPriceMatch) {
                            await WhatsAppService.sendInteractiveCard(
                                replyTo,
                                `You have an active setup in progress. Reply \`0\` to cancel it first, or finish your current step.`
                            );
                            continue;
                        }

                        if (/^(sent|dispatched)$/i.test(textBody)) {
                            await handleActionId(`DISPATCH_${deal.reference}`, from, replyTo);
                            continue;
                        }
                        if (/^arrived$/i.test(textBody)) {
                            await handleActionId(`ARRIVED_${deal.reference}`, from, replyTo);
                            continue;
                        }
                        if (deal.status === 'INITIATED' && /^(accept|yes)$/i.test(textBody)) {
                            await finalizeAndSendPaymentAccount(deal.id, replyTo);
                            continue;
                        }
                        if (deal.status === 'INITIATED' && /^(decline|no)$/i.test(textBody)) {
                            await prisma.escrowDeal.update({ where: { id: deal.id }, data: { status: 'CANCELLED' } });
                            await WhatsAppService.sendInteractiveCard(replyTo, `❌ Order *${deal.orderTag}* cancelled.`);
                            await WhatsAppService.sendInteractiveCard(
                                getBuyerReplyTarget(deal),
                                `❌ Seller declined order *${deal.orderTag}* (${deal.itemTitle}). No payment was made.`
                            );
                            continue;
                        }
                        if (deal.status === 'INITIATED' && explicitPriceMatch) {
                            const updatedPrice = Number(explicitPriceMatch[1].replace(/,/g, ''));
                            if (updatedPrice >= 500) {
                                const newFee = EscrowProvider.calculatePlatformFee(updatedPrice);
                                const newTotal = updatedPrice + newFee;
                                await prisma.escrowDeal.update({
                                    where: { id: deal.id },
                                    data: {
                                        itemAmount: updatedPrice,
                                        platformFee: newFee,
                                        totalAmount: newTotal
                                    }
                                });
                                await finalizeAndSendPaymentAccount(deal.id, replyTo);
                                continue;
                            }
                        }
                    }
                }

                // 2b. Non-swipe fallback for latest INITIATED order awaiting seller confirmation
                if (/^(accept|decline)$/i.test(textBody)) {
                    const pendingConfirmation = await prisma.escrowDeal.findFirst({
                        where: { sellerPhone: from, status: 'INITIATED' },
                        orderBy: { createdAt: 'desc' }
                    });
                    if (pendingConfirmation) {
                        if (/^accept$/i.test(textBody)) {
                            await finalizeAndSendPaymentAccount(pendingConfirmation.id, replyTo);
                        } else {
                            await prisma.escrowDeal.update({
                                where: { id: pendingConfirmation.id },
                                data: { status: 'CANCELLED' }
                            });
                            await WhatsAppService.sendInteractiveCard(replyTo, `❌ Order *${pendingConfirmation.orderTag}* cancelled.`);
                            await WhatsAppService.sendInteractiveCard(
                                getBuyerReplyTarget(pendingConfirmation),
                                `❌ Seller declined order *${pendingConfirmation.orderTag}* (${pendingConfirmation.itemTitle}).`
                            );
                        }
                        continue;
                    }
                }

                // 3. Inline Media: Dispute Proof (if buyer has OPEN dispute) OR Receipt/APK Forensics
                if (msg.wwebMedia?.base64) {
                    const buffer = Buffer.from(msg.wwebMedia.base64, 'base64');
                    const openDisputeDeal = await prisma.escrowDeal.findFirst({
                        where: { buyerPhone: from, status: 'DISPUTED', disputeProofDeadline: { not: null } },
                        orderBy: { updatedAt: 'desc' }
                    });
                    if (openDisputeDeal) {
                        const cryptoMod = await import('crypto');
                        const evidenceHash = cryptoMod.createHash('sha256').update(buffer).digest('hex');
                        await DisputeProvider.submitDisputeProof(openDisputeDeal.id, evidenceHash);
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `📸 *Dispute Proof Received for ${openDisputeDeal.orderTag}!*\nEvidence Hash: \`${evidenceHash.slice(0, 16)}...\`\n\nFunds remain frozen and escalated for SecureShip admin + 3-way review.`
                        );
                        await WhatsAppService.sendInteractiveCard(
                            openDisputeDeal.sellerPhone,
                            `⚠️ Buyer submitted photo/video proof for *${openDisputeDeal.orderTag}*. Dispute is now under SecureShip review.`
                        );
                        continue;
                    }

                    if (msg.wwebMedia.type === 'image') {
                        const scan = ForensicsProvider.scanReceiptBuffer(buffer, msg.wwebMedia.filename);
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `🧾 *Receipt Forensics: ${scan.verdict}* (Risk ${scan.riskScore}/100)\n${scan.reasons.join('\n')}\n\nReply *0* for Menu.`
                        );
                    } else {
                        const scan = ForensicsProvider.scanFileMagicBytes(buffer, msg.wwebMedia.filename);
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `📎 *File Scan (${msg.wwebMedia.filename}): ${scan.verdict}* (Risk ${scan.riskScore}/100)\n${scan.reasons.join('\n')}\n\nReply *0* for Menu.`
                        );
                    }
                    await clearBotSession(userKey);
                    continue;
                }

                if (msg.type === 'image' && msg.image?.id) {
                    const buffer = await WhatsAppService.downloadMedia(msg.image.id);
                    if (buffer) {
                        const scan = ForensicsProvider.scanReceiptBuffer(buffer, `${msg.image.id}.jpg`);
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `🧾 *Receipt Forensics: ${scan.verdict}* (Risk ${scan.riskScore}/100)\n${scan.reasons.join('\n')}`
                        );
                    }
                    await clearBotSession(userKey);
                    continue;
                }

                // 3b. Rider 3rd-Party Delivery Code: "DELIVERED #SS-1042 4829"
                const deliveredMatch = textBody.match(/^DELIVERED\s+(#?SS-\d+)\s+(\d{4})$/i);
                if (deliveredMatch) {
                    try {
                        const deal = await DisputeProvider.confirmRiderDeliveryCode(deliveredMatch[1], deliveredMatch[2]);
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `✅ *3rd-Party Delivery Confirmed for ${deal.orderTag}!*`
                        );
                        await WhatsAppService.sendInteractiveCard(
                            getBuyerReplyTarget(deal),
                            `📦 Rider confirmed delivery of *${deal.orderTag}* (${deal.itemTitle}) using the 4-digit delivery code.\n\nReply with your *4-digit Release PIN* to pay the seller, or *DISPUTE* with photo proof before the timer ends.`
                        );
                    } catch (err: any) {
                        await WhatsAppService.sendInteractiveCard(replyTo, `❌ Delivery code failed: ${err.message}`);
                    }
                    continue;
                }

                // 3c. Anti-Spam Community Report: "REPORT 08031234567 sent fake shoe"
                const reportMatch = textBody.match(/^REPORT\s+(\S+)\s+(.+)$/i);
                if (reportMatch) {
                    const target = reportMatch[1].trim();
                    const reason = reportMatch[2].trim();
                    const indicatorType = /^\d{10}$/.test(target)
                        ? 'BANK_ACCOUNT'
                        : target.startsWith('@')
                        ? 'SOCIAL_HANDLE'
                        : target.includes('.')
                        ? 'DOMAIN'
                        : 'PHONE';
                    const normalizedTarget = indicatorType === 'PHONE' ? normalizeNgPhone(target) : target.replace(/^@/, '');
                    try {
                        const res = await ForensicsProvider.submitAntiSpamReport(
                            indicatorType,
                            normalizedTarget,
                            from,
                            reason
                        );
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `📝 *Unverified Report Logged*\n` +
                                `Target: ${res.report.maskedValue}\n` +
                                `Unverified Warnings: ${res.report.unverifiedCount} | Verified Disputes: ${res.report.verifiedCount}\n\n` +
                                `ℹ️ Note: Unverified reports show a caution warning only. Sellers are only penalized by *verified paid Escrow disputes with proof*.`
                        );
                    } catch (err: any) {
                        await WhatsAppService.sendInteractiveCard(replyTo, `⚠️ Report blocked: ${err.message}`);
                    }
                    continue;
                }

                // 4. Product Link Deep-Link: "BUY iPhone 11 Screen FROM @musagadgets FOR 45000"
                const buyLinkMatch = textBody.match(/^BUY\s+(.+?)\s+FROM\s+(@?[A-Z0-9_+-]+)\s+FOR\s+([\d,]+)/i);
                if (buyLinkMatch) {
                    const itemTitle = buyLinkMatch[1].trim();
                    const sellerRef = buyLinkMatch[2].trim();
                    const amount = Number(buyLinkMatch[3].replace(/,/g, ''));
                    if (amount >= 500) {
                        await clearBotSession(userKey);
                        await createAndNotifyEscrow(from, sellerRef, itemTitle, amount, replyTo);
                        continue;
                    }
                }

                // 5. Vendor Store Deep-Link: "ORDER FROM @musagadgets"
                const orderFromMatch = textBody.match(/^ORDER\s+FROM\s+@?([A-Z0-9_-]+)/i);
                if (orderFromMatch) {
                    const handle = orderFromMatch[1];
                    const vendor = await prisma.vendorProfile.findFirst({
                        where: {
                            OR: [
                                { vendorCode: handle.toUpperCase() },
                                { user: { username: handle.toLowerCase() } }
                            ]
                        },
                        include: { user: { select: { username: true } } }
                    });
                    if (vendor) {
                        await setBotSession(userKey, 'BUY_ITEM', { sellerInput: `@${vendor.user.username}` });
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `🏪 *Paying ${vendor.businessName || vendor.vendorCode}* (@${vendor.user.username})\n` +
                                `Trust Score: *${vendor.trustScore}%* (${vendor.completedDeals} completed deals)\n\n` +
                                `What are you buying from them? (Reply with item name)`
                        );
                    } else {
                        await WhatsAppService.sendInteractiveCard(replyTo, `Vendor *@${handle}* not found. Reply *0* for Menu.`);
                    }
                    continue;
                }

                // 7. Quick 1-Line Commands: URL, Natural-Language Deal, 10-Digit Account, "orders", "sell", "link"
                const urlMatch = textBody.match(/https?:\/\/[^\s]+/i);
                if (urlMatch) {
                    const scan = await ForensicsProvider.scanUrl(urlMatch[0]);
                    await prisma.forensicsScan.create({
                        data: {
                            reference: generateRef('SCN'),
                            whatsappFrom: from,
                            scanType: 'URL_PHISHING',
                            target: urlMatch[0],
                            verdict: scan.verdict,
                            riskScore: scan.riskScore,
                            findings: { reasons: scan.reasons, ...scan.details }
                        }
                    });
                    await WhatsAppService.sendInteractiveCard(
                        replyTo,
                        `🔍 *URL Scan: ${scan.verdict}* (Risk ${scan.riskScore}/100)\n${scan.reasons.join('\n')}\n\nReply *0* for Menu.`
                    );
                    await clearBotSession(userKey);
                    continue;
                }

                const intent = EscrowProvider.parseNaturalLanguageDeal(textBody);
                if (intent) {
                    await clearBotSession(userKey);
                    await createAndNotifyEscrow(from, intent.sellerPhone, intent.itemTitle, intent.amount, replyTo);
                    continue;
                }

                if (/^(orders|my orders)$/i.test(textBody)) {
                    await handleOrdersMenu(from, replyTo, userKey, waId);
                    continue;
                }

                // 8. Active Session Step Handler (Guided Sharp Onboarding, Buying, Product Links, Numbered Menu)
                if (session.step === 'MENU_LIST' && /^\d+$/.test(textBody)) {
                    const idx = Number(textBody) - 1;
                    const actionId = session.data?.actionMap?.[idx];
                    if (actionId) {
                        await clearBotSession(userKey);
                        await handleActionId(actionId, from, replyTo);
                        continue;
                    }
                }

                if (session.step === 'SCAM_CHECK_WAIT') {
                    // Bare domain without https:// (e.g. nelfund-claim.xyz)
                    const bareDomainMatch = textBody.match(/^[a-z0-9.-]+\.[a-z]{2,}(?:\/\S*)?$/i);
                    if (bareDomainMatch) {
                        const scan = await ForensicsProvider.scanUrl(`https://${bareDomainMatch[0]}`);
                        await prisma.forensicsScan.create({
                            data: {
                                reference: generateRef('SCN'),
                                whatsappFrom: from,
                                scanType: 'URL_PHISHING',
                                target: bareDomainMatch[0],
                                verdict: scan.verdict,
                                riskScore: scan.riskScore,
                                findings: { reasons: scan.reasons, ...scan.details }
                            }
                        });
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `🔍 *Domain Scan: ${scan.verdict}* (Risk ${scan.riskScore}/100)\n${scan.reasons.join('\n')}\n\nReply *0* for Menu.`
                        );
                        await clearBotSession(userKey);
                        continue;
                    }

                    if (/^\d{10}$/.test(textBody)) {
                        const check = await ForensicsProvider.checkCrowdLedger('BANK_ACCOUNT', textBody);
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            check.flagged
                                ? `🚨 *DANGER:* Account ${textBody} has *${check.report?.reportCount}* fraud report(s): ${check.report?.reason}`
                                : `✅ Account *${textBody}* has 0 fraud reports on SecureShip.\n\nReply *2* to pay safely via Escrow, or *0* for Menu.`
                        );
                        await clearBotSession(userKey);
                        continue;
                    }
                    if (/^(?:\+?234|0)[789][01]\d{8}$/.test(textBody)) {
                        const normTarget = normalizeNgPhone(textBody);
                        const [check, vendor] = await Promise.all([
                            ForensicsProvider.checkCrowdLedger('PHONE', normTarget),
                            prisma.vendorProfile.findUnique({
                                where: { phone: normTarget },
                                include: { user: { select: { username: true } } }
                            })
                        ]);
                        const vendorNote = vendor
                            ? vendor.isBanned
                                ? `\n\n🚫 *BANNED SELLER:* ${vendor.businessName} (@${vendor.user.username}) — 3+ verified scam disputes.`
                                : `\n\n🏪 *Verified Seller:* ${vendor.businessName} (@${vendor.user.username})\nTrust Score: *${vendor.trustScore}%* (${vendor.completedDeals} completed escrow deals)`
                            : '';
                        const warningLine = check.flagged
                            ? `🚨 *HIGH RISK:* ${check.report?.verifiedCount} verified scam dispute(s) on SecureShip!`
                            : check.hasUnverifiedWarnings
                            ? `⚠️ *${check.report?.unverifiedCount} unverified report(s)* (no SecureShip deal found). Proceed with caution — use Escrow.${vendorNote}`
                            : `✅ Phone *${textBody}* has 0 fraud reports on SecureShip.${vendorNote}`;
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `${warningLine}\n\nReply *2* to pay safely via Escrow, or *0* for Menu.`
                        );
                        await clearBotSession(userKey);
                        continue;
                    }

                    // Check @username handle
                    if (/^@[a-z0-9_]{3,24}$/i.test(textBody)) {
                        const handle = textBody.slice(1).toLowerCase();
                        const [check, vendor] = await Promise.all([
                            ForensicsProvider.checkCrowdLedger('SOCIAL_HANDLE', handle),
                            prisma.vendorProfile.findFirst({
                                where: { user: { username: handle } },
                                include: { user: { select: { username: true } } }
                            })
                        ]);
                        if (check.flagged) {
                            await WhatsAppService.sendInteractiveCard(
                                replyTo,
                                `🚨 *DANGER:* Handle @${handle} has *${check.report?.reportCount}* fraud report(s): ${check.report?.reason}`
                            );
                        } else if (vendor) {
                            await WhatsAppService.sendInteractiveCard(
                                replyTo,
                                `🏪 *Verified Seller: @${vendor.user.username}*\nBusiness: ${vendor.businessName}\nTrust Score: *${vendor.trustScore}%* (${vendor.completedDeals} completed deals, ${vendor.disputedDeals} disputes)\n\nReply *2* to buy safely from them.`
                            );
                        } else {
                            await WhatsAppService.sendInteractiveCard(
                                replyTo,
                                `ℹ️ *@${handle}* has 0 fraud reports and is not yet registered on SecureShip. Always pay via Escrow (reply *2*).`
                            );
                        }
                        await clearBotSession(userKey);
                        continue;
                    }
                }

                // --- Guided Buying Flow ---
                if (session.step === 'BUY_ITEM') {
                    const itemTitle = textBody.slice(0, 100);
                    if (session.data?.sellerInput) {
                        await setBotSession(userKey, 'BUY_AMOUNT', { itemTitle, sellerInput: session.data.sellerInput });
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `Got it (*${itemTitle}*). How much are you paying in Naira? (e.g. \`45000\`)`
                        );
                    } else {
                        await setBotSession(userKey, 'BUY_SELLER', { itemTitle });
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `Got it (*${itemTitle}*).\nWhat is the seller's *phone number* (e.g. \`08031234567\`) or *@username*?`
                        );
                    }
                    continue;
                }

                if (session.step === 'BUY_SELLER') {
                    const cleanSeller = textBody.trim().replace(/^@/, '');
                    const normSeller = normalizeNgPhone(cleanSeller);
                    const vendor = await prisma.vendorProfile.findFirst({
                        where: {
                            OR: [
                                { phone: normSeller },
                                { vendorCode: cleanSeller.toUpperCase() },
                                { user: { username: cleanSeller.toLowerCase() } }
                            ]
                        },
                        include: { user: { select: { username: true } } }
                    });
                    await setBotSession(userKey, 'BUY_AMOUNT', { ...session.data, sellerInput: textBody });
                    const sellerLine = vendor
                        ? `✅ Seller found: *${vendor.businessName}* (@${vendor.user.username} | Trust: ${vendor.trustScore}%)\n`
                        : '';
                    const coldSellerLine = vendor
                        ? ''
                        : `⚠️ This seller isn't registered on SecureShip yet. Share this onboarding link with them: ${VendorProvider.buildSellerOnboardingLink()}\n\n`;
                    await WhatsAppService.sendInteractiveCard(
                        replyTo,
                        `${sellerLine}${coldSellerLine}How much are you paying in Naira? (e.g. \`45000\`)`
                    );
                    continue;
                }

                if (session.step === 'BUY_AMOUNT') {
                    const amount = Number(textBody.replace(/[^\d.]/g, ''));
                    if (!Number.isFinite(amount) || amount < 500) {
                        await WhatsAppService.sendInteractiveCard(replyTo, `Please enter a valid amount of at least ₦500 (e.g. \`18500\`).`);
                        continue;
                    }
                    const { itemTitle, sellerInput } = session.data;
                    await clearBotSession(userKey);
                    await createAndNotifyEscrow(from, sellerInput, itemTitle, amount, replyTo);
                    continue;
                }

                // --- Sharp 30-Second Seller Onboarding Flow ---
                if (session.step === 'ONBOARD_NAME') {
                    const businessName = textBody.slice(0, 80);
                    await setBotSession(userKey, 'ONBOARD_USERNAME', { businessName });
                    await WhatsAppService.sendInteractiveCard(
                        replyTo,
                        `Great, *${businessName}*!\nNow pick a unique *@username* (letters/numbers only, e.g. \`musagadgets\`):`
                    );
                    continue;
                }

                if (session.step === 'ONBOARD_USERNAME') {
                    const clean = textBody.toLowerCase().replace(/^@/, '').replace(/[^a-z0-9_]/g, '');
                    if (clean.length < 3 || clean.length > 24 || RESERVED_USERNAMES.has(clean)) {
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `❌ Invalid or reserved username. Pick 3–24 letters/numbers (e.g. \`chefmariam\`):`
                        );
                        continue;
                    }
                    const existing = await prisma.user.findUnique({ where: { username: clean } });
                    const senderVariants = collectSenderVariants(from, waId);
                    const existingIsSelf = Boolean(
                        existing &&
                            ((existing.phone && senderVariants.includes(existing.phone)) ||
                                (existing.whatsappId && senderVariants.includes(existing.whatsappId)))
                    );
                    if (existing && !existingIsSelf) {
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `❌ *@${clean}* is already taken. Try another username:`
                        );
                        continue;
                    }
                    await setBotSession(userKey, 'ONBOARD_BANK', { ...session.data, username: clean });
                    await WhatsAppService.sendInteractiveCard(
                        replyTo,
                        `✅ *@${clean}* is yours!\n\nFinally, send your *Bank Name & 10-digit Account Number*:\nExample: \`GTBank 0123456789\` or \`OPay 8031234567\``
                    );
                    continue;
                }

                if (session.step === 'ONBOARD_BANK') {
                    const bankInfo = await resolveBankFromText(textBody);
                    if (!bankInfo) {
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `❌ Please include both your bank name and 10-digit account number (e.g. \`OPay 8031234567\` or \`GTBank 0123456789\`).`
                        );
                        continue;
                    }
                    try {
                        const result = await VendorProvider.onboardByWhatsAppPhone(
                            from,
                            bankInfo.code,
                            bankInfo.accountNumber,
                            session.data.businessName,
                            session.data.username,
                            bankInfo.name,
                            waId || undefined
                        );
                        await clearBotSession(userKey);
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `🎉 *Seller Account Activated!*\n` +
                                `Username: *@${result.username}*\n` +
                                `Verified Name: *${result.profile.resolvedAccountName}*\n` +
                                `Bank: ${bankInfo.name} (${bankInfo.accountNumber})\n\n` +
                                `🔗 *Your Store Link (Put in IG/TikTok/WhatsApp Bio):*\n${result.waMeLink}\n\n` +
                                `📋 *1-Tap Order Board:*\n${result.magicBoardUrl}\n\n` +
                                `Reply *4* to create a specific Product Payment Link, or *0* for Menu.`
                        );
                    } catch (err: any) {
                        await WhatsAppService.sendInteractiveCard(replyTo, `❌ Bank verification failed: ${err.message}. Try again or reply *0* for Menu.`);
                    }
                    continue;
                }

                // --- Product Payment Link Creation Flow ---
                if (session.step === 'CREATE_PRODUCT_ITEM') {
                    await setBotSession(userKey, 'CREATE_PRODUCT_PRICE', { itemTitle: textBody.slice(0, 100) });
                    await WhatsAppService.sendInteractiveCard(
                        replyTo,
                        `Got it (*${textBody.slice(0, 100)}*). What is the price in Naira? (e.g. \`45000\`)`
                    );
                    continue;
                }

                if (session.step === 'CREATE_PRODUCT_PRICE') {
                    const amount = Number(textBody.replace(/[^\d.]/g, ''));
                    if (!Number.isFinite(amount) || amount < 500) {
                        await WhatsAppService.sendInteractiveCard(replyTo, `Please enter a valid price of at least ₦500 (e.g. \`25000\`).`);
                        continue;
                    }
                    const itemTitle = String(session.data?.itemTitle || 'Item').slice(0, 100);
                    const vendor = await findVendorBySender(from, waId);
                    if (!vendor) {
                        await clearBotSession(userKey);
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `We couldn't find your seller profile. Reply *3* to complete your 30-second seller setup, then create your product link.`
                        );
                        continue;
                    }
                    const handle = vendor.user.username;
                    const fee = EscrowProvider.calculatePlatformFee(amount);
                    const link = VendorProvider.buildProductLink(handle, itemTitle, amount);
                    await clearBotSession(userKey);
                    await WhatsAppService.sendInteractiveCard(
                        replyTo,
                        `🔗 *Product Escrow Link Created!*\n` +
                            `Item: *${itemTitle}*\n` +
                            `Your Payout: *₦${amount.toLocaleString()}*\n` +
                            `Buyer Escrow Fee: ₦${fee.toLocaleString()} (Buyer pays ₦${(amount + fee).toLocaleString()})\n\n` +
                            `Copyable caption:\n*BUY ${itemTitle} FROM @${handle} FOR ${amount}*\n\n` +
                            `Clickable WhatsApp link:\n${link}\n\n` +
                            `When they tap it, SecureShip generates a single-use virtual account and notifies you once real money lands.`
                    );
                    continue;
                }

                // 7. 4-digit release PIN: only after active session prompts have had precedence.
                const explicitPinMatch = textBody.match(/^#?(SS-\d+)\s+(\d{4})$/i);
                if (explicitPinMatch) {
                    const orderTag = explicitPinMatch[1].toUpperCase().startsWith('#')
                        ? explicitPinMatch[1].toUpperCase()
                        : `#${explicitPinMatch[1].toUpperCase()}`;
                    const pin = explicitPinMatch[2];
                    const deal = await prisma.escrowDeal.findFirst({
                        where: {
                            orderTag,
                            buyerPhone: { in: senderVariants },
                            status: { in: ['SETTLED_LOCKED', 'DISPATCHED'] }
                        }
                    });
                    if (deal) {
                        try {
                            const res = await EscrowProvider.releaseWithPin(deal.reference, pin);
                            await WhatsAppService.sendInteractiveCard(
                                replyTo,
                                buyerReleaseMessage(deal.orderTag, res.payout.status, res.receiptNumber)
                            );
                            await WhatsAppService.sendInteractiveCard(
                                deal.sellerPhone,
                                sellerReleaseMessage(
                                    deal.orderTag,
                                    res.sellerPayoutAmount,
                                    res.payout.status,
                                    res.receiptNumber
                                )
                            );
                        } catch (err: any) {
                            await WhatsAppService.sendInteractiveCard(replyTo, `❌ PIN check failed: ${err.message}`);
                        }
                    } else {
                        await WhatsAppService.sendInteractiveCard(replyTo, `❌ Order ${orderTag} was not found for this WhatsApp number.`);
                    }
                    continue;
                }

                if (session.step === 'IDLE' && /^\d{4}$/.test(textBody)) {
                    const activeDeals = await prisma.escrowDeal.findMany({
                        where: {
                            buyerPhone: { in: senderVariants },
                            status: { in: ['SETTLED_LOCKED', 'DISPATCHED'] }
                        },
                        orderBy: { createdAt: 'desc' },
                        take: 10
                    });

                    if (activeDeals.length === 1) {
                        const activeDeal = activeDeals[0];
                        try {
                            const res = await EscrowProvider.releaseWithPin(activeDeal.reference, textBody);
                            await WhatsAppService.sendInteractiveCard(
                                replyTo,
                                buyerReleaseMessage(activeDeal.orderTag, res.payout.status, res.receiptNumber)
                            );
                            await WhatsAppService.sendInteractiveCard(
                                activeDeal.sellerPhone,
                                sellerReleaseMessage(
                                    activeDeal.orderTag,
                                    res.sellerPayoutAmount,
                                    res.payout.status,
                                    res.receiptNumber
                                )
                            );
                        } catch (err: any) {
                            await WhatsAppService.sendInteractiveCard(replyTo, `❌ PIN check failed: ${err.message}`);
                        }
                        continue;
                    }

                    if (activeDeals.length > 1) {
                        const orderLines = activeDeals
                            .map((deal, index) => `${index + 1}. ${deal.orderTag} — ${deal.itemTitle}`)
                            .join('\n');
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `You have multiple active orders. Reply the exact order format below first, then your PIN:\n\`#SS-1042 4829\`\n\n${orderLines}`
                        );
                        continue;
                    }
                }

                // 9. Main Menu Number Selections (1–7)
                if (textBody === '1') {
                    await setBotSession(userKey, 'SCAM_CHECK_WAIT', {});
                    await WhatsAppService.sendInteractiveCard(
                        replyTo,
                        `🔍 *Scam Shield Ready*\nForward or paste any:\n• Suspicious link / website\n• 10-digit bank account\n• Seller phone number\n• Bank receipt screenshot or APK file`
                    );
                    continue;
                }

                if (textBody === '2') {
                    await setBotSession(userKey, 'BUY_ITEM', {});
                    await WhatsAppService.sendInteractiveCard(
                        replyTo,
                        `🔒 *Buy Safely with Escrow*\nWhat are you buying?\n_(Tip: You can also type everything in 1 line, e.g. "Buying HP Charger from 08031234567 for 18500")_`
                    );
                    continue;
                }

                if (textBody === '3' || /^(sell|onboard|become a seller)$/i.test(textBody)) {
                    const existingVendor = await findVendorBySender(from, waId);
                    if (existingVendor) {
                        const storeLink = VendorProvider.buildWaMeLink(`@${existingVendor.user.username}`);
                        const boardLink = buildWebUrl(`/v/${existingVendor.magicBoardToken}`);
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `🏪 *Your Seller Profile*\n` +
                                `Business: *${existingVendor.businessName}*\n` +
                                `Username: *@${existingVendor.user.username}*\n` +
                                `Payout Bank: ${existingVendor.bankName} (${existingVendor.accountNumber})\n\n` +
                                `🔗 *Store Link:*\n${storeLink}\n\n` +
                                `📋 *1-Tap Order Board:*\n${boardLink}\n\n` +
                                `Reply *4* to create a Product Link, or *0* for Menu.`
                        );
                    } else {
                        await setBotSession(userKey, 'ONBOARD_NAME', {});
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `🏪 *30-Second Seller Setup*\nWhat is your *Business Name* (or your full name)?`
                        );
                    }
                    continue;
                }

                if (textBody === '4' || /^(link|create link|product link)$/i.test(textBody)) {
                    const existingVendor = await findVendorBySender(from, waId);
                    if (!existingVendor) {
                        await setBotSession(userKey, 'ONBOARD_NAME', {});
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `Before creating a Product Payment Link, let's set up your payout bank in 30 seconds.\nWhat is your *Business Name* (or full name)?`
                        );
                    } else {
                        await setBotSession(userKey, 'CREATE_PRODUCT_ITEM', {});
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `🔗 *Create Product Payment Link*\nWhat product or service are you selling? (e.g. \`iPhone 11 Screen\`)`
                        );
                    }
                    continue;
                }

                if (textBody === '5') {
                    await handleOrdersMenu(from, replyTo, userKey, waId);
                    continue;
                }

                if (textBody === '6' || /^(pin|set pin|setup pin|change pin)$/i.test(textBody)) {
                    const setupLink = await buildPinSetupLink(from);
                    await WhatsAppService.sendInteractiveCard(
                        replyTo,
                        `🔐 *Set or change your Release PIN securely*\nOpen this private link on a trusted device:\n${setupLink}\n\nThe link expires in 10 minutes. SecureShip will never ask for your bank PIN, OTP, BVN, or card details in chat. Your 4-digit SecureShip Release PIN is only used to release an inspected order.`
                    );
                    continue;
                }

                if (textBody === '7' || /^(web|app|dashboard|web dashboard|portal|website)$/i.test(textBody)) {
                    const variants = collectSenderVariants(from, waId);
                    const user = await prisma.user.findFirst({
                        where: { OR: [{ phone: { in: variants } }, { whatsappId: { in: variants } }] },
                        select: { id: true, isSuspended: true, deletedAt: true }
                    });

                    if (!user || user.deletedAt) {
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `💻 *SecureShip Web Dashboard*\n\nWe couldn't find an account on this WhatsApp number yet.\nReply *2* to buy safely or *3* to set up selling, then send *web* again.`
                        );
                        continue;
                    }

                    if (user.isSuspended) {
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `Your SecureShip account is suspended. Contact support for help.`
                        );
                        continue;
                    }

                    const loginLink = await createLoginLink({
                        userId: user.id,
                        phone: from,
                        requestedUserAgent: 'whatsapp-bot'
                    });

                    await WhatsAppService.sendInteractiveCard(
                        replyTo,
                        `💻 *Your SecureShip Web Dashboard*\n\n` +
                            `Open this private link on the device where you want to sign in:\n${loginLink}\n\n` +
                            `It expires in ${LOGIN_LINK_TTL_MINUTES} minutes and can only be used once. Never forward it — anyone with the link can open your account.`
                    );
                    continue;
                }

                // 10. Quick 10-digit account check even without menu
                if (/^\d{10}$/.test(textBody)) {
                    const check = await ForensicsProvider.checkCrowdLedger('BANK_ACCOUNT', textBody);
                    await WhatsAppService.sendInteractiveCard(
                        replyTo,
                        check.flagged
                            ? `🚨 *DANGER:* Account ${textBody} has *${check.report?.reportCount}* fraud report(s): ${check.report?.reason}`
                            : `✅ Account *${textBody}* has 0 fraud reports on SecureShip. Reply *2* to pay safely via Escrow.`
                    );
                    continue;
                }

                // 11. New sender fallback: start quick onboarding instead of a generic menu
                if (session.step === 'IDLE' && (await isNewSender(from, waId))) {
                    await startNewUserOnboarding(replyTo, userKey);
                    continue;
                }

                // 11b. Default Main Menu
                await sendMainMenu(replyTo, userKey);
                } catch (error: any) {
                    logger.error('WhatsApp message processing failed', error, {
                        from,
                        replyTo,
                        step: 'message'
                    });
                    try {
                        await WhatsAppService.sendInteractiveCard(
                            replyTo,
                            `❌ Something went wrong while processing your message. Please reply *0* for the menu and try again.`
                        );
                    } catch (fallbackError: any) {
                        logger.error('Failed to send WhatsApp error fallback', fallbackError, { to: replyTo });
                    }
                }
            }
        }
    }
}

export async function startWhatsAppWorker(): Promise<Worker | null> {
    const ok = await isRedisReachable();
    if (!ok) {
        console.log('\x1b[33m⚠ Redis not reachable; WhatsApp events will process inline (no BullMQ queue).\x1b[0m');
        return null;
    }

    const worker = new Worker(
        QUEUE_NAME,
        async (job) => {
            await processWhatsAppPayload(job.data);
        },
        { connection: getRedisConnectionConfig(), lockDuration: 120000 }
    );

    worker.on('failed', (job, err) => {
        logger.error('WhatsApp worker job failed', err, { jobId: job?.id });
    });

    return worker;
}
