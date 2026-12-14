const prisma = require('../lib/prisma');
const paymentProvider = require('../services/flutterwaveProvider');
const { TransactionStatus } = require('@prisma/client');
const crypto = require('crypto');
const { getWalletCreditAmount } = require('../lib/paymentUtils');
const { logWebhookEvent, updateWebhookEvent } = require('../lib/webhookLogger');
const redis = require('../lib/redis');

/**
 * Timing-safe string comparison for webhook hash verification
 */
function safeCompare(a, b) {
    try {
        return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
    } catch {
        return false; // different lengths
    }
}


/**
 * Flutterwave Webhook Handler
 * Handles: Gateway payments (FUND-FLW-*), Dedicated VA transfers (VA-REG-*), Flight payments (FLT-*)
 */
const handleFlutterwaveWebhook = async (req, res) => {
    const secretHash = process.env.FLW_WEBHOOK_HASH;
    const signature = req.headers['verif-hash'];

    if (!signature || !safeCompare(signature, secretHash)) {
        console.warn('[FLW Webhook] ❌ Invalid hash from IP:', req.ip);
        return res.status(401).end();
    }

    const payload = req.body;
    const eventId = await logWebhookEvent('FLUTTERWAVE', payload, payload.event, payload.data?.tx_ref);

    // Always acknowledge 200 IMMEDIATELY to prevent FLW from retrying and queueing
    res.status(200).end();

    // FLW sends different event keys depending on payment method
    const eventType = payload.event || payload['event.type'];
    const validEvents = ['charge.completed', 'BANK_TRANSFER_TRANSACTION', 'transfer.completed'];

    if (!validEvents.includes(eventType) || payload.data?.status !== 'successful') {
        await updateWebhookEvent(eventId, 'SKIPPED', `Event type '${eventType}' or status '${payload.data?.status}' not valid.`);
        return;
    }

    try {
        const data = payload.data;
        const flwId = data.id;
        const reference = data.txRef || data.tx_ref;
        const orderRef = data.orderRef || data.order_ref;

        console.log(`[FLW Webhook] 📩 Event: ${eventType} | FLW ID: ${flwId} | Ref: ${reference} | OrderRef: ${orderRef}`);

        // 1. Re-verify with Flutterwave API (prevents payload spoofing)
        let verifiedData;
        try {
            verifiedData = await paymentProvider.verifyTransaction(reference);
        } catch (verifyError) {
            // CRITICAL: If verification fails due to network error, DO NOT silently drop.
            // Log it so the sync job can recover this transaction later.
            console.error(`[FLW Webhook] ⚠️ Verification API failed for Ref: ${reference} | Error: ${verifyError.message}`);
            await updateWebhookEvent(eventId, 'FAILED', `Verification API failed: ${verifyError.message}`);
            return; // Exit — the sync job will recover this transaction
        }

        if (!verifiedData || verifiedData.status !== "successful") {
            console.error(`[FLW Webhook] ❌ Verification status: ${verifiedData?.status || 'null'} for Ref: ${reference}`);
            await updateWebhookEvent(eventId, 'FAILED', `Verification status not successful: ${verifiedData?.status || 'null'}`);
            return;
        }

        console.log(`[FLW Webhook] ✅ Verified: Amount: ₦${verifiedData.amount} | Charged: ₦${verifiedData.charged_amount} | Fee: ₦${verifiedData.app_fee}`);
        const totalPaidByCustomer = Number(verifiedData.amount);

        // 2. Route to the correct handler based on reference prefix
        let userId;
        let internalReference = reference;
        let walletCreditAmount = 0;
        let isExistingTransaction = false;

        // ── CASE: Flight Payment ──
        if (reference && reference.startsWith('FLT-')) {
            const flightTx = await prisma.flightTransaction.findUnique({
                where: { reference },
                select: {
                    reference: true,
                    flightRequestId: true,
                    wallet: { select: { userId: true } }
                }
            });

            if (!flightTx) {
                console.error(`[FLW Webhook] ❌ Unknown Flight reference: ${reference}`);
                await updateWebhookEvent(eventId, 'FAILED', `Unknown Flight reference: ${reference}`);
                return;
            }

            await prisma.$transaction(async (tx) => {
                const flightReq = await tx.flightBookingRequest.findUnique({
                    where: { id: flightTx.flightRequestId }
                });

                if (flightReq.status !== 'QUOTED') {
                    console.log(`[FLW Webhook] Flight ${flightReq.id} already in status: ${flightReq.status}. Skipping.`);
                    await updateWebhookEvent(eventId, 'SKIPPED', `Flight ${flightReq.id} already in status: ${flightReq.status}`);
                    return;
                }

                await tx.flightBookingRequest.update({
                    where: { id: flightTx.flightRequestId },
                    data: { status: 'PAID_PROCESSING' }
                });

                await tx.flightRequestActivity.create({
                    data: {
                        requestId: flightTx.flightRequestId,
                        userId: flightTx.wallet.userId,
                        previousState: flightReq.status,
                        newState: 'PAID_PROCESSING',
                        actionDetails: `User paid NGN ${totalPaidByCustomer} via Flutterwave`
                    }
                });
            }, {
                maxWait: 10000,
                timeout: 15000
            });

            console.log(`[FLW Webhook] ✅ Flight payment processed: ${reference}`);
            await updateWebhookEvent(eventId, 'PROCESSED', `Flight payment processed for ${reference}`);
            return; // Exit early — flights don't credit wallet
        }

        // ── CASE A: Gateway Funding (FUND-FLW-* or FUND-*) ──
        if (reference && reference.startsWith('FUND-')) {
            const existingTx = await prisma.transaction.findUnique({
                where: { reference },
                select: { userId: true, id: true, amount: true, status: true }
            });

            if (!existingTx) {
                console.error(`[FLW Webhook] ❌ Unknown gateway reference: ${reference}`);
                await updateWebhookEvent(eventId, 'FAILED', `Unknown gateway reference: ${reference}`);
                return;
            }

            userId = existingTx.userId;
            walletCreditAmount = getWalletCreditAmount(totalPaidByCustomer);
            isExistingTransaction = true;
            console.log(`[FLW Webhook] 🔀 Gateway flow | User: ${userId} | Credit: ₦${walletCreditAmount}`);
        }
        // ── CASE B: Dedicated Virtual Account (VA-REG-*) ──
        else if (reference && reference.startsWith('VA-REG-')) {
            // The reference format is: VA-REG-<timestamp>-<userId>
            // userId is a UUID (contains dashes), so we must rejoin everything after the 3rd dash
            const parts = reference.split('-');
            if (parts.length < 4) {
                console.error(`[FLW Webhook] ❌ Malformed VA-REG reference: ${reference}`);
                await updateWebhookEvent(eventId, 'FAILED', `Malformed VA-REG reference: ${reference}`);
                return;
            }
            userId = parts.slice(3).join('-');

            // Validate the userId actually exists in the database
            const kycRecord = await prisma.kycData.findFirst({
                where: { userId },
                select: { id: true }
            });

            if (!kycRecord) {
                console.error(`[FLW Webhook] ❌ No KYC record for userId parsed from VA ref: ${reference} → userId: ${userId}`);
                await updateWebhookEvent(eventId, 'FAILED', `No KYC record for userId parsed from VA ref: ${reference}`);
                return;
            }

            internalReference = `VA-IN-${flwId}`;
            walletCreditAmount = getWalletCreditAmount(totalPaidByCustomer);
            console.log(`[FLW Webhook] 🔀 Dedicated VA flow | User: ${userId} | Credit: ₦${walletCreditAmount}`);
        }
        // ── CASE C: Fallback — match by orderRef (account_reference in KycData) ──
        else if (orderRef) {
            const kycRecord = await prisma.kycData.findUnique({
                where: { accountReference: orderRef },
                select: { userId: true }
            });

            if (!kycRecord) {
                console.error(`[FLW Webhook] ❌ No KYC record found for orderRef: ${orderRef}`);
                await updateWebhookEvent(eventId, 'FAILED', `No KYC record found for orderRef: ${orderRef}`);
                return;
            }

            userId = kycRecord.userId;
            internalReference = `VA-IN-${flwId}`;
            walletCreditAmount = getWalletCreditAmount(totalPaidByCustomer);
            console.log(`[FLW Webhook] 🔀 OrderRef fallback flow | User: ${userId} | Credit: ₦${walletCreditAmount}`);
        }

        // ── Guard: Must have resolved a userId and credit amount ──
        if (!userId || walletCreditAmount <= 0) {
            console.error(`[FLW Webhook] ❌ FAILED to associate payment: FLW ID ${flwId} | Ref ${reference} | OrderRef ${orderRef}`);
            await updateWebhookEvent(eventId, 'FAILED', `Failed to associate payment: FLW ID ${flwId}`);
            return;
        }

        // 3. Atomic Database Update (Race-Condition Safe)
        await prisma.$transaction(async (tx) => {
            const platformFee = Math.max(0, totalPaidByCustomer - walletCreditAmount);
            let isNewSuccess = false;

            if (isExistingTransaction) {
                // UPDATE existing PENDING gateway transaction
                const updateResult = await tx.transaction.updateMany({
                    where: {
                        reference: internalReference,
                        status: { not: 'SUCCESS' }
                    },
                    data: {
                        status: 'SUCCESS',
                        providerReference: String(flwId),
                        fee: platformFee
                    }
                });

                if (updateResult.count === 0) {
                    console.log(`[FLW Webhook] ⏭️ Already processed: ${internalReference}`);
                    await updateWebhookEvent(eventId, 'SKIPPED', `Transaction ${internalReference} already processed.`);
                    return;
                }
                isNewSuccess = true;
            } else {
                // CREATE new transaction for dedicated VA payments
                try {
                    await tx.transaction.create({
                        data: {
                            userId,
                            amount: walletCreditAmount,
                            fee: platformFee,
                            type: 'WALLET_FUNDING',
                            status: 'SUCCESS',
                            reference: internalReference,
                            providerReference: String(flwId),
                            metadata: {
                                totalCharged: totalPaidByCustomer,
                                method: data.payment_type || 'transfer',
                                originalRef: reference
                            }
                        }
                    });
                    isNewSuccess = true;
                } catch (e) {
                    if (e.code === 'P2002') {
                        console.log(`[FLW Webhook] ⏭️ Duplicate VA webhook suppressed: ${flwId}`);
                        await updateWebhookEvent(eventId, 'SKIPPED', `Duplicate VA webhook suppressed: ${flwId}`);
                        return;
                    }
                    throw e;
                }
            }

            // Credit wallet ONLY if a new successful record was just written
            if (isNewSuccess) {
                await tx.wallet.upsert({
                    where: { userId },
                    update: { balance: { increment: walletCreditAmount } },
                    create: { userId, balance: walletCreditAmount }
                });
                console.log(`[FLW Webhook] 💰 Credited User ${userId} with ₦${walletCreditAmount} (Fee: ₦${platformFee})`);

                // --- WhatsApp Notification Trigger ---
                redis.publishEvent('wallet_funded', {
                    userId,
                    amount: walletCreditAmount,
                    reference: internalReference
                });

                // --- Push Notification ---
                const userObj = await tx.user.findUnique({
                    where: { id: userId },
                    select: { expoPushToken: true }
                });
                
                if (userObj?.expoPushToken) {
                    const { sendPushNotification } = require('../lib/notificationUtils');
                    sendPushNotification(
                        userObj.expoPushToken,
                        "Wallet Credited! 🎊",
                        `Your wallet has been credited with ₦${walletCreditAmount}.`,
                        { type: "WALLET_FUNDING", reference: internalReference }
                    ).catch(err => console.error("Push notification error:", err));
                }
            }
        }, {
            maxWait: 10000,
            timeout: 15000
        });

        await updateWebhookEvent(eventId, 'PROCESSED');

    } catch (error) {
        console.error('[FLW Webhook] 🔥 Critical Error:', error.message, error.stack?.split('\n')[1]);
        await updateWebhookEvent(eventId, 'FAILED', error.message);
    }
};

module.exports = { handleFlutterwaveWebhook };