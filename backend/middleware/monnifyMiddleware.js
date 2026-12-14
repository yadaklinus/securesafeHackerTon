const crypto = require('crypto');
const prisma = require('@/lib/prisma');
const monnifyProvider = require('@/services/monnifyProvider');
const { TransactionStatus, TransactionType } = require('@prisma/client');
const { getWalletCreditAmount } = require('@/lib/paymentUtils');
const { logWebhookEvent, updateWebhookEvent } = require('@/lib/webhookLogger');

const verifySignature = (rawBody, signature) => {
    const secret = process.env.MONNIFY_SECRET_KEY;
    const hash = crypto
        .createHmac('sha512', secret)
        .update(rawBody)
        .digest('hex');
    return hash === signature;
};

const handleMonnifyWebhook = async (req, res) => {
    const signature = req.headers['monnify-signature'];


    // 1. Security: Verify HMAC-SHA512 Signature
    if (!signature || !req.rawBody || !verifySignature(req.rawBody, signature)) {
        console.warn("[Monnify Webhook] Invalid signature from IP:", req.ip);
        return res.status(401).end();
    }

    const payload = req.body;
    const eventId = await logWebhookEvent('MONNIFY', payload, payload.eventType, payload.eventData?.paymentReference);

    // 2. Immediate Acknowledge (Best Practice)
    res.status(200).end();

    const { eventType, eventData } = payload;


    if (eventType !== 'SUCCESSFUL_TRANSACTION' || eventData.paymentStatus !== 'PAID') {
        await updateWebhookEvent(eventId, 'SKIPPED', `Event type '${eventType}' or status '${eventData.paymentStatus}' not valid.`);
        return;
    }

    try {
        const flwId = eventData.transactionReference; // Monnify's internal ID
        const paymentRef = eventData.paymentReference; // Our internal Ref
        const amountPaid = Number(eventData.amountPaid);

        // 3. Double-Check via API (Safety)
        const verifiedData = await monnifyProvider.verifyTransaction(paymentRef);
        if (verifiedData.status !== 'successful') return;

        let userId;
        let internalReference = paymentRef;
        let walletCreditAmount = 0;
        const productType = eventData.product?.type;

        // 4. Determine Association
        if (paymentRef && paymentRef.startsWith('FLT-')) {
            // FLIGHT PAYMENT BRANCH
            const flightTx = await prisma.flightTransaction.findUnique({
                where: { reference: paymentRef },
                include: { wallet: true }
            });

            if (!flightTx) {
                console.error(`[Monnify Webhook] Unknown Flight ref: ${paymentRef}`);
                return;
            }

            await prisma.$transaction(async (tx) => {
                const flightReq = await tx.flightBookingRequest.findUnique({
                    where: { id: flightTx.flightRequestId }
                });

                if (flightReq.status !== 'QUOTED') {
                    console.log(`[Monnify Webhook] Flight ${flightReq.id} already processed.`);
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
                        actionDetails: `User paid NGN ${amountPaid} via Monnify Transfer`
                    }
                });
                console.log(`[Monnify Webhook] Flight Payment SUCCESS: Request ${flightTx.flightRequestId}`);
            }, {
                maxWait: 10000,
                timeout: 15000
            });

            return; // Flight payments do not credit wallet, exit early.
        }

        if (productType === 'RESERVED_ACCOUNT') {
            const accountRef = eventData.product.reference;
            const kycRecord = await prisma.kycData.findUnique({
                where: { accountReference: accountRef }
            });

            if (!kycRecord) {
                console.error(`[Monnify] Unlinked Reserved Account: ${accountRef}`);
                return;
            }

            userId = kycRecord.userId;
            internalReference = `VA-MNFY-${flwId}`;
            walletCreditAmount = getWalletCreditAmount(amountPaid);
        } else {
            const existingTx = await prisma.transaction.findUnique({
                where: { reference: paymentRef }
            });

            if (!existingTx) {
                // Fix: Changed 'reference' to 'paymentRef' to avoid ReferenceError
                console.error(`[Webhook] Unknown reference: ${paymentRef}`);
                return;
            }

            userId = existingTx.userId;
            walletCreditAmount = getWalletCreditAmount(amountPaid);
        }

        if (!userId) return;

        const fee = amountPaid - walletCreditAmount;

        // 5. Atomic DB Update (Idempotent & Race-Condition Safe)
        await prisma.$transaction(async (tx) => {

            if (productType === 'RESERVED_ACCOUNT') {
                // CASE A: Virtual Account Funding (Create new record)
                try {
                    await tx.transaction.create({
                        data: {
                            userId,
                            amount: walletCreditAmount,
                            fee: fee,
                            type: TransactionType.WALLET_FUNDING,
                            status: TransactionStatus.SUCCESS,
                            reference: internalReference, // Must be mapped as @unique in Prisma schema
                            providerReference: flwId,
                            metadata: {
                                method: eventData.paymentMethod,
                                monnifyRef: flwId,
                                totalReceived: amountPaid
                            }
                        }
                    });

                    // Only hits this if create succeeds (meaning no duplicate existed)
                    await tx.wallet.update({
                        where: { userId },
                        data: { balance: { increment: walletCreditAmount } }
                    });

                    // --- WhatsApp Notification Trigger ---
                    const { publishEvent } = require('@/lib/redis');
                    publishEvent('wallet_funded', {
                        userId,
                        amount: walletCreditAmount,
                        reference: internalReference
                    }).catch(err => console.error("WhatsApp Pub/Sub error:", err));

                    // --- Push Notification ---
                    const userObj = await tx.user.findUnique({
                        where: { id: userId },
                        select: { expoPushToken: true }
                    });
                    
                    if (userObj?.expoPushToken) {
                        const { sendPushNotification } = require('@/lib/notificationUtils');
                        sendPushNotification(
                            userObj.expoPushToken,
                            "Wallet Credited! 🎊",
                            `Your wallet has been credited with ₦${walletCreditAmount}.`,
                            { type: "WALLET_FUNDING", reference: internalReference }
                        ).catch(err => console.error("Push notification error:", err));
                    }

                } catch (e) {
                    if (e.code === 'P2002') {
                        console.log(`[Webhook] Duplicate Virtual Account webhook suppressed: ${flwId}`);
                        return; // Safely exit, already processed
                    }
                    throw e;
                }
            } else {
                // CASE B: Standard Gateway (Update existing PENDING record)
                // Use updateMany to prevent race conditions. It will only update if NOT already SUCCESS.
                const updateResult = await tx.transaction.updateMany({
                    where: {
                        reference: internalReference,
                        status: { not: TransactionStatus.SUCCESS }
                    },
                    data: {
                        status: TransactionStatus.SUCCESS,
                        providerReference: flwId,
                        fee: fee
                    }
                });

                // If count is 0, the record was already marked SUCCESS by a concurrent webhook
                if (updateResult.count === 0) {
                    console.log(`[Webhook] Duplicate Gateway webhook suppressed: ${flwId}`);
                    return;
                }

                // Only hits this if exactly 1 record was updated from PENDING to SUCCESS
                await tx.wallet.update({
                    where: { userId },
                    data: { balance: { increment: walletCreditAmount } }
                });

                // --- WhatsApp Notification Trigger ---
                const { publishEvent } = require('@/lib/redis');
                publishEvent('wallet_funded', {
                    userId,
                    amount: walletCreditAmount,
                    reference: internalReference
                }).catch(err => console.error("WhatsApp Pub/Sub error:", err));

                // --- Push Notification ---
                const userObj = await tx.user.findUnique({
                    where: { id: userId },
                    select: { expoPushToken: true }
                });
                
                if (userObj?.expoPushToken) {
                    const { sendPushNotification } = require('@/lib/notificationUtils');
                    sendPushNotification(
                        userObj.expoPushToken,
                        "Wallet Credited! 🎊",
                        `Your wallet has been credited with ₦${walletCreditAmount}.`,
                        { type: "WALLET_FUNDING", reference: internalReference }
                    ).catch(err => console.error("Push notification error:", err));
                }
            }

        });

        await updateWebhookEvent(eventId, 'PROCESSED');

    } catch (error) {
        console.error('[Monnify Webhook Error]:', error.message);
        await updateWebhookEvent(eventId, 'FAILED', error.message);
    }
};

module.exports = { handleMonnifyWebhook };