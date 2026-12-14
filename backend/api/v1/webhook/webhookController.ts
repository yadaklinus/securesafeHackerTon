import { Request, Response } from 'express';
import prisma from '@/lib/prisma';
import { acquireIdempotencyLock } from '@/lib/redis';
import { EscrowProvider } from '@/services/escrowProvider';
import { PaymentProvider, PaymentGatewayName } from '@/services/paymentProvider';
import { enqueueWhatsAppEvent } from '@/services/whatsappQueue';
import { WhatsAppService } from '@/services/whatsappService';

/**
 * Meta WhatsApp Cloud API Webhook Verification (GET /api/v1/webhook/whatsapp)
 */
export function verifyWhatsAppChallenge(req: Request, res: Response) {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    const expectedToken = process.env.WHATSAPP_VERIFY_TOKEN || 'secureship_verify_token';

    if (mode === 'subscribe' && token === expectedToken) {
        return res.status(200).send(challenge);
    }
    return res.status(403).json({ status: 'ERROR', message: 'Webhook verification failed.' });
}

/**
 * Meta WhatsApp Cloud API Ingestion (POST /api/v1/webhook/whatsapp)
 * Validates HMAC via middleware, queues to BullMQ, and acknowledges 200 OK in < 50ms.
 */
export async function ingestWhatsAppWebhook(req: Request, res: Response) {
    try {
        await prisma.webhookLog.create({
            data: {
                provider: 'WHATSAPP',
                eventType: 'messages',
                signatureOk: true,
                processed: false,
                payload: req.body
            }
        });

        await enqueueWhatsAppEvent(req.body);
        return res.status(200).json({ status: 'RECEIVED' });
    } catch (error: any) {
        console.error('[WhatsApp Webhook Error]:', error);
        return res.status(200).json({ status: 'RECEIVED' });
    }
}

/**
 * Licensed Payment Gateway Settlement Webhook (Paystack / Monnify / Flutterwave)
 * Enforces Redis SET NX idempotency + PostgreSQL row-level lock (SELECT ... FOR UPDATE)
 */
export async function ingestPaymentWebhook(req: any, res: Response) {
    const provider: PaymentGatewayName = req.paymentProvider || 'PAYSTACK';
    const event = req.body?.event || req.body?.eventType || req.body?.['event.type'] || 'charge.success';
    const data = req.body?.data || req.body?.eventData || {};
    const reference =
        data.reference ||
        data.paymentReference ||
        data.tx_ref ||
        data.txRef ||
        data.transactionReference ||
        data.orderRef ||
        data.order_ref;
    const orderRef = data.orderRef || data.order_ref;
    const providerTxId = data.id;

    let amountPaidNgn = 0;
    if (provider === 'PAYSTACK') {
        amountPaidNgn = typeof data.amount === 'number' ? data.amount / 100 : 0;
    } else if (provider === 'MONNIFY') {
        amountPaidNgn = Number(data.amountPaid || data.amount || 0);
    } else {
        amountPaidNgn = Number(data.amount || data.charged_amount || 0);
    }

    const logEntry = await prisma.webhookLog.create({
        data: {
            provider,
            eventType: event,
            reference: reference || null,
            signatureOk: true,
            processed: false,
            payload: req.body
        }
    });

    if (!reference) {
        return res.status(200).json({ status: 'IGNORED', message: 'No transaction reference.' });
    }

    // 1. Out-of-band API re-verification (when live provider keys are configured)
    let verifiedTxRef: string | undefined;
    let verifiedFlwRef: string | undefined;
    try {
        const verification = await PaymentProvider.verifyTransaction(provider, reference, providerTxId);
        if (!verification.verified) {
            await prisma.webhookLog.update({
                where: { id: logEntry.id },
                data: { error: 'Out-of-band provider verification returned non-successful status.' }
            });
            return res.status(200).json({ status: 'REJECTED', message: 'Out-of-band provider verification failed.' });
        }
        if (verification.amountNgn && verification.amountNgn > 0) {
            amountPaidNgn = verification.amountNgn;
        }
        verifiedTxRef = verification.txRef;
        verifiedFlwRef = verification.flwRef;
    } catch (verifyErr: any) {
        console.error(`[Payment Webhook] Out-of-band verification error (${provider}):`, verifyErr.message);
        await prisma.webhookLog.update({
            where: { id: logEntry.id },
            data: { error: verifyErr.message }
        });
        return res.status(502).json({ status: 'ERROR', message: 'Provider verification failed.' });
    }

    const matchRefs = Array.from(new Set([reference, orderRef, verifiedTxRef].filter(Boolean) as string[]));

    // 2. Redis SET NX Idempotency Lock
    const lockAcquired = await acquireIdempotencyLock(`pay_wh:${event}:${reference}`, 86400);
    if (!lockAcquired) {
        return res.status(200).json({ status: 'DUPLICATE_IGNORED' });
    }

    try {
        let releasePinToSend: string | null = null;
        let settledDeal: any = null;
        let usesPersonalPin = false;

        await prisma.$transaction(async (tx) => {
            const rows = await tx.$queryRaw<Array<{ id: string }>>`
                SELECT id FROM "EscrowDeal"
                WHERE reference = ANY(${matchRefs}) OR "externalReference" = ANY(${matchRefs})
                FOR UPDATE
            `;

            if (!rows.length) return;

            const deal = await tx.escrowDeal.findUnique({ where: { id: rows[0].id } });
            if (!deal) return;

            // Already settled guard
            if (['SETTLED_LOCKED', 'DISPATCHED', 'RELEASED'].includes(deal.status)) {
                return;
            }

            const nextFunded = Number(deal.amountFunded) + amountPaidNgn;
            const totalRequired = Number(deal.totalAmount);

            if (nextFunded < totalRequired) {
                await tx.escrowDeal.update({
                    where: { id: deal.id },
                    data: {
                        amountFunded: nextFunded,
                        status: 'PARTIALLY_FUNDED'
                    }
                });
                return;
            }

            const buyer = await tx.user.findFirst({
                where: {
                    OR: [{ phone: deal.buyerPhone }, { whatsappId: deal.buyerPhone }]
                },
                select: { releasePinHash: true, releasePinSalt: true }
            });

            const pin = EscrowProvider.generateReleasePin();
            const pinHash = buyer?.releasePinHash && buyer.releasePinSalt
                ? buyer.releasePinHash
                : EscrowProvider.hashPin(pin, deal.reference);
            usesPersonalPin = Boolean(buyer?.releasePinHash && buyer.releasePinSalt);

            const settledAt = new Date();
            const dispatchSlaDeadline = new Date(settledAt.getTime() + 48 * 60 * 60 * 1000);

            settledDeal = await tx.escrowDeal.update({
                where: { id: deal.id },
                data: {
                    amountFunded: nextFunded,
                    status: 'SETTLED_LOCKED',
                    releasePinHash: pinHash,
                    settledAt,
                    metadata: {
                        ...(typeof deal.metadata === 'object' && deal.metadata !== null ? deal.metadata : {}),
                        providerTxId,
                        flwRef: verifiedFlwRef,
                        verifiedAt: settledAt.toISOString(),
                        dispatchSlaDeadline: dispatchSlaDeadline.toISOString()
                    }
                }
            });

            await tx.ledgerEntry.create({
                data: {
                    dealId: deal.id,
                    type: 'ESCROW_PRINCIPAL',
                    direction: 'CREDIT',
                    amount: Number(deal.itemAmount) + Number(deal.deliveryFee),
                    description: `Escrow inflow settled for ${deal.orderTag}`
                }
            });

            releasePinToSend = usesPersonalPin ? null : pin;
        }, { timeout: 15000 });

        if (settledDeal && (releasePinToSend || usesPersonalPin)) {
            // Notify buyer with secret 4-digit release PIN & seller that funds are locked
            await Promise.allSettled([
                WhatsAppService.sendInteractiveCard(
                    settledDeal.buyerPhone,
                    usesPersonalPin
                        ? `Payment Verified for ${settledDeal.orderTag} (${settledDeal.itemTitle}).\nUse your personal 4-digit release PIN after inspecting the item. Reply \`set pin\` if you need to change it. Never share it with the seller.`
                        : `Payment Verified for ${settledDeal.orderTag} (${settledDeal.itemTitle}).\nYour secret 4-digit Release PIN is: ${releasePinToSend}\nShare this PIN ONLY after inspecting your item.`
                ),
                WhatsAppService.sendInteractiveCard(
                    settledDeal.sellerPhone,
                    `${settledDeal.orderTag} | PAID (NGN ${settledDeal.itemAmount})\nBuyer: ${settledDeal.buyerPhone}\nItem: ${settledDeal.itemTitle}\nFunds Verified & Locked — Safe to Dispatch.`,
                    [{ id: `DISPATCH_${settledDeal.reference}`, title: `Mark ${settledDeal.orderTag} Sent` }]
                )
            ]);
        }

        await prisma.webhookLog.update({
            where: { id: logEntry.id },
            data: { processed: true }
        });

        return res.status(200).json({ status: 'OK' });
    } catch (error: any) {
        console.error('[Payment Webhook Error]:', error);
        return res.status(500).json({ status: 'ERROR', message: 'Webhook processing failed.' });
    }
}
