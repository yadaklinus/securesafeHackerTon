import { Response, NextFunction } from 'express';
import crypto from 'crypto';

function safeCompare(a: string, b: string): boolean {
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

function isConfigured(val?: string): boolean {
    return Boolean(val && !val.includes('your_') && val.trim().length > 6);
}

/**
 * Unsigned webhooks are only allowed in local development when the operator
 * explicitly opts in. Production always requires a valid signature.
 */
function allowsUnverifiedWebhooks(): boolean {
    return process.env.NODE_ENV !== 'production' && process.env.ALLOW_UNVERIFIED_WEBHOOKS === 'true';
}

/**
 * Verifies Meta WhatsApp Cloud API X-Hub-Signature-256 against req.rawBody
 */
export const verifyWhatsAppSignature = (req: any, res: Response, next: NextFunction) => {
    const appSecret = process.env.WHATSAPP_APP_SECRET;
    if (!appSecret) {
        if (process.env.NODE_ENV === 'production') {
            return res.status(500).json({ status: 'ERROR', message: 'WHATSAPP_APP_SECRET not configured.' });
        }
        return next();
    }

    const signature = req.headers['x-hub-signature-256'] as string | undefined;
    if (!signature || !req.rawBody) {
        return res.status(401).json({ status: 'ERROR', message: 'Missing WhatsApp HMAC signature.' });
    }

    const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(req.rawBody).digest('hex');
    if (!safeCompare(signature, expected)) {
        return res.status(403).json({ status: 'ERROR', message: 'Invalid WhatsApp HMAC signature.' });
    }

    next();
};

/**
 * Verifies Paystack (HMAC-SHA512), Monnify (HMAC-SHA512), or Flutterwave (verif-hash) webhook signatures.
 *
 * A missing or placeholder secret is treated as a configuration failure, not as
 * permission to accept unsigned traffic. This prevents forged "payment
 * successful" / "transfer successful" callbacks from moving money.
 */
export const verifyPaymentSignature = (req: any, res: Response, next: NextFunction) => {
    const paystackSig = req.headers['x-paystack-signature'] as string | undefined;
    const monnifySig = req.headers['monnify-signature'] as string | undefined;
    const flwHash = req.headers['verif-hash'] as string | undefined;

    if (flwHash) {
        req.paymentProvider = 'FLUTTERWAVE';
        const secretHash = process.env.FLW_WEBHOOK_HASH;
        if (!isConfigured(secretHash)) {
            return res.status(503).json({
                status: 'ERROR',
                message: 'FLW_WEBHOOK_HASH is not configured. Flutterwave webhooks are rejected until it is set.'
            });
        }
        if (!safeCompare(flwHash, secretHash!)) {
            return res.status(401).json({ status: 'ERROR', message: 'Invalid Flutterwave verif-hash.' });
        }
        return next();
    }

    if (monnifySig) {
        req.paymentProvider = 'MONNIFY';
        const monnifySecret = process.env.MONNIFY_SECRET_KEY;
        if (!isConfigured(monnifySecret)) {
            return res.status(503).json({
                status: 'ERROR',
                message: 'MONNIFY_SECRET_KEY is not configured. Monnify webhooks are rejected until it is set.'
            });
        }
        if (!req.rawBody) {
            return res.status(400).json({ status: 'ERROR', message: 'Missing rawBody.' });
        }
        const expected = crypto.createHmac('sha512', monnifySecret!).update(req.rawBody).digest('hex');
        if (!safeCompare(monnifySig, expected)) {
            return res.status(401).json({ status: 'ERROR', message: 'Invalid Monnify signature.' });
        }
        return next();
    }

    if (paystackSig) {
        req.paymentProvider = 'PAYSTACK';
        const paystackSecret = process.env.PAYSTACK_SECRET_KEY || process.env.WEBHOOK_SECRET;
        if (!isConfigured(paystackSecret)) {
            return res.status(503).json({
                status: 'ERROR',
                message: 'PAYSTACK_SECRET_KEY is not configured. Paystack webhooks are rejected until it is set.'
            });
        }
        if (!req.rawBody) {
            return res.status(400).json({ status: 'ERROR', message: 'Missing rawBody.' });
        }
        const expected = crypto.createHmac('sha512', paystackSecret!).update(req.rawBody).digest('hex');
        if (!safeCompare(paystackSig, expected)) {
            return res.status(401).json({ status: 'ERROR', message: 'Invalid Paystack signature.' });
        }
        return next();
    }

    if (allowsUnverifiedWebhooks()) {
        req.paymentProvider = (process.env.PAYMENT_PROVIDER || 'PAYSTACK').toUpperCase();
        return next();
    }

    return res.status(401).json({ status: 'ERROR', message: 'Missing payment webhook signature.' });
};
