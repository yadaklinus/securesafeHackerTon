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
 * Verifies Paystack (HMAC-SHA512), Monnify (HMAC-SHA512), or Flutterwave (verif-hash) webhook signatures
 */
export const verifyPaymentSignature = (req: any, res: Response, next: NextFunction) => {
    const paystackSig = req.headers['x-paystack-signature'] as string | undefined;
    const monnifySig = req.headers['monnify-signature'] as string | undefined;
    const flwHash = req.headers['verif-hash'] as string | undefined;

    if (flwHash) {
        req.paymentProvider = 'FLUTTERWAVE';
        const secretHash = process.env.FLW_WEBHOOK_HASH;
        if (isConfigured(secretHash) && !safeCompare(flwHash, secretHash!)) {
            return res.status(401).json({ status: 'ERROR', message: 'Invalid Flutterwave verif-hash.' });
        }
        return next();
    }

    if (monnifySig) {
        req.paymentProvider = 'MONNIFY';
        const monnifySecret = process.env.MONNIFY_SECRET_KEY;
        if (isConfigured(monnifySecret)) {
            if (!req.rawBody) return res.status(400).json({ status: 'ERROR', message: 'Missing rawBody.' });
            const expected = crypto.createHmac('sha512', monnifySecret!).update(req.rawBody).digest('hex');
            if (!safeCompare(monnifySig, expected)) {
                return res.status(401).json({ status: 'ERROR', message: 'Invalid Monnify signature.' });
            }
        }
        return next();
    }

    if (paystackSig) {
        req.paymentProvider = 'PAYSTACK';
        const paystackSecret = process.env.PAYSTACK_SECRET_KEY || process.env.WEBHOOK_SECRET;
        if (isConfigured(paystackSecret)) {
            if (!req.rawBody) return res.status(400).json({ status: 'ERROR', message: 'Missing rawBody.' });
            const expected = crypto.createHmac('sha512', paystackSecret!).update(req.rawBody).digest('hex');
            if (!safeCompare(paystackSig, expected)) {
                return res.status(401).json({ status: 'ERROR', message: 'Invalid Paystack signature.' });
            }
        }
        return next();
    }

    if (process.env.NODE_ENV === 'production') {
        return res.status(401).json({ status: 'ERROR', message: 'Missing payment webhook signature.' });
    }

    req.paymentProvider = (process.env.PAYMENT_PROVIDER || 'PAYSTACK').toUpperCase();
    next();
};
