const prisma = require('@/lib/prisma');
const paystackProvider = require('@/services/paystackProvider');
const { TransactionStatus } = require('@prisma/client');
const crypto = require('crypto');
const { getWalletCreditAmount } = require('@/lib/paymentUtils');
const redis = require('@/lib/redis');

/**
 * Logic: Reverse-calculate the principal to credit the wallet
 * based on the ₦40 / 2% / ₦2000 fee structure.
 */

/**
 * Paystack Webhook Handler
 */
const handlePaystackWebhook = async (req, res) => {
    const secret = process.env.PAYSTACK_SECRET_KEY;
    const signature = req.headers['x-paystack-signature'];

    // 1. Validate Event Origin
    if (!req.rawBody) {
        console.warn('[Paystack Webhook] Missing raw body for signature verification');
        return res.status(400).end();
    }

    const hash = crypto.createHmac('sha512', secret)
        .update(req.rawBody)
        .digest('hex');

    if (hash !== signature) {
        console.warn('[Paystack Webhook] Invalid signature from IP:', req.ip);
        return res.status(401).end();
    }

    // Always acknowledge 200 to Paystack immediately to avoid timeouts
    res.status(200).end();

    const { event, data } = req.body;

    try {
        // CASE A: Successful Payment
        if (event === 'charge.success') {
            await handleChargeSuccess(data);
        }
        // CASE B: Dedicated Account Assignment
        else if (event === 'dedicatedaccount.assign.success') {
            await handleDvaAssignment(data);
        }
        else {
            // Ignored event
        }
    } catch (error) {
        console.error("[Paystack Webhook] Logic Error:", error.message);
    }
};

/**
 * Handle successful payment charge
 */
const handleChargeSuccess = async (data) => {
    const reference = data.reference;
    const amount = data.amount / 100; // Paystack amount is in kobo
    const pstkId = String(data.id);

    // 1. Verify with Paystack API (Security check)
    const verifiedData = await paystackProvider.verifyTransaction(reference);
    if (verifiedData.status !== 'success') {
        console.error(`[Paystack Webhook] Verification failed for Ref: ${reference}`);
        return;
    }

    const totalPaid = Number(verifiedData.amount);
    const walletCreditAmount = getWalletCreditAmount(totalPaid);

    // 2. Atomic DB Update
    await prisma.$transaction(async (tx) => {
        // Check for existing pending transaction
        const existingTx = await tx.transaction.findUnique({
            where: { reference },
            select: {
                id: true,
                status: true,
                userId: true,
                metadata: true
            }
        });

        if (!existingTx || existingTx.status !== TransactionStatus.PENDING) {
            return;
        }

        const userId = existingTx.userId;
        const platformFee = Math.max(0, totalPaid - walletCreditAmount);

        // Update Wallet
        await tx.wallet.update({
            where: { userId },
            data: { balance: { increment: walletCreditAmount } }
        });

        // Update Transaction
        await tx.transaction.update({
            where: { id: existingTx.id },
            data: {
                status: TransactionStatus.SUCCESS,
                providerReference: pstkId,
                fee: platformFee,
                metadata: {
                    ...existingTx.metadata,
                    webhookPayload: {
                        channel: data.channel,
                        paidAt: data.paid_at
                    }
                }
            }
        });
    }, {
        maxWait: 10000,
        timeout: 15000
    });

    // --- WhatsApp Notification Trigger ---
    redis.publishEvent('wallet_funded', {
        userId,
        amount: walletCreditAmount,
        reference
    });

    // --- Push Notification ---
    const userObj = await prisma.user.findUnique({
        where: { id: userId },
        select: { expoPushToken: true }
    });
    
    if (userObj?.expoPushToken) {
        const { sendPushNotification } = require('@/lib/notificationUtils');
        sendPushNotification(
            userObj.expoPushToken,
            "Wallet Credited! 🎊",
            `Your wallet has been credited with ₦${walletCreditAmount}.`,
            { type: "WALLET_FUNDING", reference }
        ).catch(err => console.error("Push notification error:", err));
    }
};

/**
 * Handle successful dedicated account assignment
 */
const handleDvaAssignment = async (data) => {
    const customerEmail = data.customer.email;
    const bankDetails = data.dedicated_account;

    if (!bankDetails) return;

    try {
        const user = await prisma.user.findUnique({
            where: { email: customerEmail },
            select: {
                id: true,
                kycData: {
                    select: { id: true }
                }
            }
        });

        if (!user || !user.kycData) {
            console.error(`[Paystack Webhook] User not found for DVA (Email redacted)`);
            return;
        }

        await prisma.kycData.update({
            where: { userId: user.id },
            data: {
                virtualAccountNumber: bankDetails.account_number,
                bankName: bankDetails.bank.name,
                status: 'VERIFIED',
                verifiedAt: new Date()
            }
        });

    } catch (error) {
        console.error("[Paystack Webhook] DVA Logic Error:", error.message);
    }
};

module.exports = { handlePaystackWebhook };
