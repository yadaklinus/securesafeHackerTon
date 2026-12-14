const prisma = require('@/lib/prisma');
const monnifyProvider = require('@/services/monnifyProvider');
const { encrypt } = require('@/lib/crypto');
const { TransactionType, TransactionStatus } = require('@prisma/client');
const { z } = require('zod');
/**
 * Start Monnify Gateway Funding (Standard Checkout)
 * Initialized with the requested amount; fees are handled internally by the provider service.
 */
const kycSchema = z.object({
    nin: z.string().length(11, "A valid 11-digit NIN is required").optional(),
    bvn: z.string().length(11, "A valid 11-digit BVN is required").optional(),
}).refine((data) => data.nin || data.bvn, {
    message: "A valid 11-digit NIN or BVN is required"
});

const formatZodError = (error) => {
    if (!error || !error.issues) return "Validation failed";
    return error.issues.map(err => err.message).join(", ");
};

const initGatewayFunding = async (req, res) => {
    const { amount } = req.body;
    const userId = req.user.id;

    if (!amount || amount < 100) {
        return res.status(400).json({ status: "ERROR", message: "Minimum funding amount is ₦100" });
    }

    try {
        const user = await prisma.user.findUnique({ 
            where: { id: userId },
            select: { id: true, email: true, fullName: true }
        });
        if (!user) return res.status(404).json({ status: "ERROR", message: "User not found" });

        const paymentData = await monnifyProvider.createDynamicAccount(
            amount,
            user.fullName || "Mufti Pay User",
            user.email,
            `FUND-MNFY-${Date.now()}-${userId}`,
            "Wallet Top-up"
        );

        await prisma.transaction.create({
            data: {
                userId,
                amount: amount,
                type: TransactionType.WALLET_FUNDING,
                status: TransactionStatus.PENDING,
                reference: paymentData.paymentReference,
                metadata: {
                    provider: "MONNIFY",
                    transactionReference: paymentData.transactionReference,
                    accountDetails: {
                        accountNumber: paymentData.accountNumber,
                        accountName: paymentData.accountName,
                        bankName: paymentData.bankName,
                        amount: paymentData.amount
                    }
                }
            }
        });

        res.status(200).json({
            status: "OK",
            accountNumber: paymentData.accountNumber,
            accountName: paymentData.accountName,
            bankName: paymentData.bankName,
            amount: paymentData.amount,
            reference: paymentData.paymentReference
        });
    } catch (error) {
        console.error("[Monnify Init Error]:", error.message);
        res.status(500).json({ status: "ERROR", message: "Failed to initialize Monnify gateway" });
    }
};

/**
 * Verify NIN/BVN and Create Dedicated Monnify Virtual Account
 */
const createAccount = async (req, res) => {
    const validation = kycSchema.safeParse(req.body);

    if (!validation.success) {
        return res.status(400).json({
            status: "ERROR",
            message: formatZodError(validation.error)
        });
    }

    const { bvn, nin, firstName, lastName } = req.body;
    const idNumber = nin || bvn;
    const userId = req.user.id;

    try {
        const user = await prisma.user.findUnique({
            where: { id: userId },
            select: {
                id: true,
                email: true,
                fullName: true,
                kycData: true
            }
        });

        if (!user) return res.status(404).json({ status: "ERROR", message: "User not found" });

        if (user.kycData?.virtualAccountNumber) {
            return res.status(200).json({
                status: "OK",
                message: "Dedicated account already exists.",
                data: {
                    bank: user.kycData.bankName,
                    accountNumber: user.kycData.virtualAccountNumber,
                    accountName: user.fullName
                }
            });
        }

        // Use submitted first/last name if provided, otherwise fallback to database user.fullName
        let accountFullName = user.fullName || "Mufti Pay User";
        if (firstName && lastName) {
            accountFullName = `${firstName.trim()} ${lastName.trim()}`;
        }

        /**
         * 1. Request Monnify Reserved Account using NIN or BVN
         */
        const mnfyAccount = await monnifyProvider.createVirtualAccount({
            email: user.email,
            bvn: bvn,
            nin: nin,
            fullName: accountFullName,
            userId: userId
        });

        // 2. Encrypt ID number for security
        const encryptedId = encrypt(idNumber);

        // 3. Atomic DB Update
        await prisma.$transaction([
            prisma.kycData.upsert({
                where: { userId },
                create: {
                    userId,
                    encryptedBvn: encryptedBvn,
                    virtualAccountNumber: mnfyAccount.account_number,
                    bankName: mnfyAccount.bank_name,
                    accountReference: mnfyAccount.order_ref,
                    status: 'VERIFIED',
                    verifiedAt: new Date()
                },
                update: {
                    encryptedBvn: encryptedBvn,
                    virtualAccountNumber: mnfyAccount.account_number,
                    bankName: mnfyAccount.bank_name,
                    accountReference: mnfyAccount.order_ref,
                    status: 'VERIFIED',
                    verifiedAt: new Date()
                }
            }),
            prisma.user.update({
                where: { id: userId },
                data: { isKycVerified: true }
            })
        ]);

        res.status(200).json({
            status: "OK",
            message: "Monnify dedicated account activated",
            data: {
                bank: mnfyAccount.bank_name,
                accountNumber: mnfyAccount.account_number,
                accountName: mnfyAccount.account_name // Legal name from Monnify
            }
        });
    } catch (error) {
        console.error("[Monnify KYC Error]:", error.message);
        return res.status(400).json({
            status: "ERROR",
            message: error.message || "Failed to create dedicated account."
        });
    }
};

module.exports = { initGatewayFunding, createAccount };