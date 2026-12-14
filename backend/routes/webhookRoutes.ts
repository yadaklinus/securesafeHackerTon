import express from 'express';
import {
    verifyWhatsAppChallenge,
    ingestWhatsAppWebhook,
    ingestPaymentWebhook
} from '@/api/v1/webhook/webhookController';
import { verifyWhatsAppSignature, verifyPaymentSignature } from '@/middleware/webhookSecurity';

const router = express.Router();

// Meta WhatsApp Cloud API
router.get('/whatsapp', verifyWhatsAppChallenge);
router.post('/whatsapp', verifyWhatsAppSignature, ingestWhatsAppWebhook);

// Licensed Payment Gateways (Paystack / Monnify / Flutterwave)
router.post('/payment', verifyPaymentSignature, ingestPaymentWebhook);
router.post('/flutterwave', verifyPaymentSignature, ingestPaymentWebhook);

export default router;
