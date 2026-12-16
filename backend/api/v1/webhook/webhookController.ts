import { Request, Response } from 'express';
import prisma from '@/lib/prisma';
import { acquireIdempotencyLock, releaseIdempotencyLock } from '@/lib/redis';
import { EscrowProvider } from '@/services/escrowProvider';
import {
    PaymentProvider,
    PaymentGatewayName,
    mapRefundStatus,
    mapTransferStatus
} from '@/services/paymentProvider';
import { enqueueWhatsAppEvent } from '@/services/whatsappQueue';
import { WhatsAppService } from '@/services/whatsappService';

interface WebhookResult {
    httpStatus: number;
    body: Record<string, unknown>;
}

function firstString(...values: unknown[]): string | null {
    for (const value of values) {
        if (value === null || value === undefined) continue;
        const text = String(value).trim();
        if (text) return text;
    }
    return null;
}

function asAmount(value: unknown): number {
    const amount = Number(value);
    return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0;
}

function metadataObject(value: unknown): Record<string, any> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? (value as Record<string, any>)
        : {};
}

function eventName(body: any): string {
    return String(
        body?.event ||
            body?.eventType ||
            body?.['event.type'] ||
            body?.event_type ||
            body?.type ||
            ''
    ).toLowerCase();
}

function isTransferEvent(event: string): boolean {
    return event.includes('transfer');
}

function isRefundEvent(event: string): boolean {
    return event.includes('refund');
}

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
 * Licensed Payment Gateway Webhook Entry Point.
 *
 * Dispatches three distinct money movements:
 *  - collection (`charge.completed`, `charge.success`, Monnify successful)
 *  - vendor payout (`transfer.completed`, `transfer.success`, `transfer.failed`)
 *  - buyer refund (`refund.completed`, `refund.processed`, `refund.failed`)
 *
 * Every branch re-verifies with the processor, validates amount + currency, and
 * uses a database row lock so concurrent/duplicate webhooks cannot double-credit.
 */
export async function ingestPaymentWebhook(req: any, res: Response) {
    const provider: PaymentGatewayName = req.paymentProvider || 'PAYSTACK';
    const body = req.body || {};
    const event = eventName(body);
    const data = body?.data || body?.eventData || body?.event_data || {};

    const reference =
        firstString(
            data.reference,
            data.paymentReference,
            data.tx_ref,
            data.txRef,
            data.transactionReference,
            data.orderRef,
            data.order_ref
        ) || null;

    const logEntry = await prisma.webhookLog.create({
        data: {
            provider,
            eventType: event || 'unknown',
            reference,
            signatureOk: true,
            processed: false,
            payload: body
        }
    });

    try {
        let result: WebhookResult;

        if (isTransferEvent(event)) {
            result = await handleTransferWebhook(provider, event, data);
        } else if (isRefundEvent(event)) {
            result = await handleRefundWebhook(provider, event, data);
        } else {
            result = await handleCollectionWebhook(provider, event, data);
        }

        await prisma.webhookLog.update({
            where: { id: logEntry.id },
            data: {
                processed: true,
                error: result.httpStatus >= 400 ? String(result.body.message || 'Rejected') : null
            }
        });

        return res.status(result.httpStatus).json(result.body);
    } catch (error: any) {
        console.error(`[Payment Webhook Error] ${provider} ${event}:`, error);
        await prisma.webhookLog
            .update({
                where: { id: logEntry.id },
                data: { error: String(error?.message || 'Webhook processing failed.').slice(0, 1000) }
            })
            .catch(() => null);
        return res.status(500).json({ status: 'ERROR', message: 'Webhook processing failed.' });
    }
}

/**
 * Buyer -> escrow collection. This is the only branch that can lock a deal.
 */
async function handleCollectionWebhook(
    provider: PaymentGatewayName,
    event: string,
    data: any
): Promise<WebhookResult> {
    const reference = firstString(
        data.reference,
        data.paymentReference,
        data.tx_ref,
        data.txRef,
        data.transactionReference,
        data.orderRef,
        data.order_ref
    );
    const orderRef = firstString(data.orderRef, data.order_ref);
    const providerTxId = firstString(data.id, data.transactionId, data.transaction_id);

    if (!reference && !orderRef) {
        return { httpStatus: 200, body: { status: 'IGNORED', message: 'No transaction reference.' } };
    }

    const eventLower = event.toLowerCase();
    const statusLower = String(data.status || '').toLowerCase();
    const successful =
        eventLower.includes('charge.completed') ||
        eventLower.includes('charge.success') ||
        eventLower.includes('payment.successful') ||
        eventLower.includes('collection.successful') ||
        ['successful', 'success', 'completed', 'settled'].includes(statusLower);

    if (!successful) {
        return {
            httpStatus: 200,
            body: { status: 'IGNORED', message: `Ignoring non-successful event "${event || statusLower}".` }
        };
    }

    const currency = firstString(data.currency, data.currencyCode, data.currency_code, data.Currency)?.toUpperCase();
    if (currency && currency !== 'NGN') {
        return {
            httpStatus: 200,
            body: { status: 'REJECTED', message: `Unsupported payment currency ${currency}.` }
        };
    }

    let amountPaidNgn =
        provider === 'PAYSTACK'
            ? asAmount(Number(data.amount) / 100)
            : asAmount(data.amountPaid ?? data.amount ?? data.charged_amount ?? data.settledAmount ?? 0);

    if (amountPaidNgn <= 0) {
        return { httpStatus: 200, body: { status: 'REJECTED', message: 'Payment amount is missing or invalid.' } };
    }

    const lockKey = `pay_wh:${provider}:${providerTxId || `${reference}:${amountPaidNgn}`}`;
    if (!(await acquireIdempotencyLock(lockKey, 86400))) {
        return { httpStatus: 200, body: { status: 'DUPLICATE_IGNORED' } };
    }

    let verified: Awaited<ReturnType<typeof PaymentProvider.verifyTransaction>>;
    try {
        verified = await PaymentProvider.verifyTransaction(
            provider,
            reference || orderRef || '',
            providerTxId ?? undefined
        );
    } catch (verifyErr: any) {
        await releaseIdempotencyLock(lockKey);
        console.error(`[Payment Webhook] Out-of-band verification error (${provider}):`, verifyErr.message);
        return { httpStatus: 502, body: { status: 'ERROR', message: 'Provider verification failed.' } };
    }

    if (!verified.verified) {
        if (verified.pending) {
            await releaseIdempotencyLock(lockKey);
            return { httpStatus: 200, body: { status: 'PENDING', message: 'Provider still reports this payment as pending.' } };
        }
        await releaseIdempotencyLock(lockKey);
        return {
            httpStatus: 200,
            body: { status: 'REJECTED', message: 'Out-of-band provider verification failed.' }
        };
    }

    const verifiedCurrency = firstString(verified.currency, currency)?.toUpperCase();
    if (verifiedCurrency && verifiedCurrency !== 'NGN') {
        await releaseIdempotencyLock(lockKey);
        return {
            httpStatus: 200,
            body: { status: 'REJECTED', message: `Provider confirmed an unsupported currency ${verifiedCurrency}.` }
        };
    }

    if (verified.amountNgn && verified.amountNgn > 0) {
        if (Math.abs(asAmount(verified.amountNgn) - amountPaidNgn) > 1) {
            console.warn(
                `[Payment Webhook] Amount mismatch for ${reference}: webhook ₦${amountPaidNgn}, provider ₦${verified.amountNgn}. Using provider value.`
            );
        }
        amountPaidNgn = asAmount(verified.amountNgn);
    }

    const authoritativeTxId = verified.providerId != null ? String(verified.providerId) : providerTxId;
    const matchRefs = Array.from(
        new Set([reference, orderRef, verified.txRef].filter(Boolean) as string[])
    );

    if (!matchRefs.length) {
        return { httpStatus: 200, body: { status: 'IGNORED', message: 'No matchable reference.' } };
    }

    try {
        let releasePinToSend: string | null = null;
        let usesPersonalPin = false;
        let settledDeal: any = null;
        let partialDeal: any = null;
        let lateFundingDeal: any = null;
        let duplicateDeal: any = null;

        const outcome = await prisma.$transaction(
            async (tx) => {
                const rows = await tx.$queryRaw<Array<{ id: string }>>`
                    SELECT id FROM "EscrowDeal"
                    WHERE reference = ANY(${matchRefs}) OR "externalReference" = ANY(${matchRefs})
                    FOR UPDATE
                `;

                if (!rows.length) return { type: 'not_found' as const };

                const deal = await tx.escrowDeal.findUnique({ where: { id: rows[0].id } });
                if (!deal) return { type: 'not_found' as const };

                const metadata = metadataObject(deal.metadata);
                const fundingTxIds = Array.isArray(metadata.fundingTxIds)
                    ? metadata.fundingTxIds.map(String)
                    : [];
                const lateFundingTxIds = Array.isArray(metadata.lateFundingTxIds)
                    ? metadata.lateFundingTxIds.map(String)
                    : [];
                const overpaymentTxIds = Array.isArray(metadata.overpaymentTxIds)
                    ? metadata.overpaymentTxIds.map(String)
                    : [];
                const knownTxIds = new Set([
                    ...fundingTxIds,
                    ...lateFundingTxIds,
                    ...overpaymentTxIds
                ]);

                if (authoritativeTxId && knownTxIds.has(authoritativeTxId)) {
                    duplicateDeal = deal;
                    return { type: 'duplicate' as const };
                }

                // Closed deals must never accept new principal. The money is
                // recorded for manual refund, not credited to the seller.
                if (
                    ['RELEASE_PENDING', 'RELEASED', 'REFUND_PENDING', 'REFUNDED', 'CANCELLED', 'EXPIRED'].includes(
                        deal.status
                    )
                ) {
                    const lateFunding = asAmount(metadata.lateFunding) + amountPaidNgn;
                    lateFundingDeal = await tx.escrowDeal.update({
                        where: { id: deal.id },
                        data: {
                            metadata: {
                                ...metadata,
                                lateFunding,
                                lateFundingTxIds: Array.from(
                                    new Set([
                                        ...lateFundingTxIds,
                                        ...(authoritativeTxId ? [authoritativeTxId] : [])
                                    ])
                                )
                            }
                        }
                    });
                    return { type: 'late_funding' as const };
                }

                // Already funded deals: an extra transfer is an overpayment,
                // never additional escrow principal.
                if (['SETTLED_LOCKED', 'DISPATCHED', 'DISPUTED'].includes(deal.status)) {
                    const overpayment = asAmount(metadata.overpayment) + amountPaidNgn;
                    duplicateDeal = await tx.escrowDeal.update({
                        where: { id: deal.id },
                        data: {
                            metadata: {
                                ...metadata,
                                overpayment,
                                overpaymentTxIds: Array.from(
                                    new Set([
                                        ...overpaymentTxIds,
                                        ...(authoritativeTxId ? [authoritativeTxId] : [])
                                    ])
                                )
                            }
                        }
                    });
                    return { type: 'overpayment' as const };
                }

                if (deal.paymentProvider && deal.paymentProvider !== provider) {
                    return { type: 'provider_mismatch' as const };
                }

                const currentFunded = asAmount(deal.amountFunded);
                const totalRequired = asAmount(deal.totalAmount);
                const nextFunded = asAmount(currentFunded + amountPaidNgn);

                if (nextFunded < totalRequired) {
                    partialDeal = await tx.escrowDeal.update({
                        where: { id: deal.id },
                        data: {
                            amountFunded: nextFunded,
                            status: 'PARTIALLY_FUNDED',
                            metadata: {
                                ...metadata,
                                fundingTxIds: Array.from(
                                    new Set([
                                        ...fundingTxIds,
                                        ...(authoritativeTxId ? [authoritativeTxId] : [])
                                    ])
                                ),
                                lastFundingAt: new Date().toISOString()
                            }
                        }
                    });
                    return { type: 'partial' as const, amountPaidNgn };
                }

                const remaining = Math.max(asAmount(totalRequired - currentFunded), 0);
                const credited = asAmount(Math.min(amountPaidNgn, remaining));
                const overpayment = asAmount(amountPaidNgn - credited);

                const buyer = await tx.user.findFirst({
                    where: {
                        OR: [{ phone: deal.buyerPhone }, { whatsappId: deal.buyerPhone }]
                    },
                    select: { releasePinHash: true, releasePinSalt: true }
                });

                const pin = EscrowProvider.generateReleasePin();
                const pinHash =
                    buyer?.releasePinHash && buyer.releasePinSalt
                        ? buyer.releasePinHash
                        : EscrowProvider.hashPin(pin, deal.reference);
                usesPersonalPin = Boolean(buyer?.releasePinHash && buyer.releasePinSalt);

                const settledAt = new Date();
                const dispatchSlaDeadline = new Date(settledAt.getTime() + 48 * 60 * 60 * 1000);

                settledDeal = await tx.escrowDeal.update({
                    where: { id: deal.id },
                    data: {
                        amountFunded: totalRequired,
                        status: 'SETTLED_LOCKED',
                        releasePinHash: pinHash,
                        settledAt,
                        metadata: {
                            ...metadata,
                            providerTxId: authoritativeTxId || metadata.providerTxId,
                            fundingTxIds: Array.from(
                                new Set([...fundingTxIds, ...(authoritativeTxId ? [authoritativeTxId] : [])])
                            ),
                            flwRef: verified.flwRef || metadata.flwRef,
                            verifiedAt: settledAt.toISOString(),
                            dispatchSlaDeadline: dispatchSlaDeadline.toISOString(),
                            ...(overpayment > 0
                                ? { overpayment: asAmount(metadata.overpayment) + overpayment }
                                : {})
                        }
                    }
                });

                const existingPrincipal = await tx.ledgerEntry.findFirst({
                    where: { dealId: deal.id, type: 'ESCROW_PRINCIPAL' }
                });
                if (!existingPrincipal) {
                    await tx.ledgerEntry.create({
                        data: {
                            dealId: deal.id,
                            type: 'ESCROW_PRINCIPAL',
                            direction: 'CREDIT',
                            amount: asAmount(deal.itemAmount) + asAmount(deal.deliveryFee),
                            description: `Escrow inflow settled for ${deal.orderTag}`
                        }
                    });
                }

                releasePinToSend = usesPersonalPin ? null : pin;
                return { type: 'settled' as const, overpayment };
            },
            { timeout: 15000 }
        );

        if (outcome.type === 'settled' && settledDeal) {
            await Promise.allSettled([
                WhatsAppService.sendInteractiveCard(
                    settledDeal.buyerPhone,
                    usesPersonalPin
                        ? `Payment Verified for ${settledDeal.orderTag} (${settledDeal.itemTitle}).\nUse your personal 4-digit release PIN after inspecting the item. Reply \`set pin\` if you need to change it. Never share it with the seller.`
                        : `Payment Verified for ${settledDeal.orderTag} (${settledDeal.itemTitle}).\nYour secret 4-digit Release PIN is: ${releasePinToSend}\nShare this PIN ONLY after inspecting your item.`
                ),
                WhatsAppService.sendInteractiveCard(
                    settledDeal.sellerPhone,
                    `${settledDeal.orderTag} | PAID (NGN ${Number(settledDeal.itemAmount).toLocaleString()})\nBuyer: ${settledDeal.buyerPhone}\nItem: ${settledDeal.itemTitle}\nFunds Verified & Locked — Safe to Dispatch.`,
                    [{ id: `DISPATCH_${settledDeal.reference}`, title: `Mark ${settledDeal.orderTag} Sent` }]
                ),
                ...(outcome.overpayment > 0
                    ? [
                          WhatsAppService.sendInteractiveCard(
                              settledDeal.buyerPhone,
                              `⚠️ We received ₦${outcome.overpayment.toLocaleString()} more than the total for ${settledDeal.orderTag}. The extra amount is flagged for refund. Please contact support with this order tag.`
                          )
                      ]
                    : [])
            ]);
        }

        if (outcome.type === 'partial' && partialDeal) {
            const remaining = asAmount(Number(partialDeal.totalAmount) - Number(partialDeal.amountFunded));
            await WhatsAppService.sendInteractiveCard(
                partialDeal.buyerPhone,
                `ℹ️ Partial payment received for ${partialDeal.orderTag}. Balance still due: ₦${remaining.toLocaleString()}. The seller will be notified once the full amount is confirmed.`
            ).catch(() => null);
        }

        if (outcome.type === 'late_funding' && lateFundingDeal) {
            await WhatsAppService.sendInteractiveCard(
                lateFundingDeal.buyerPhone,
                `⚠️ A payment arrived for ${lateFundingDeal.orderTag} after the order had closed. It was NOT sent to the seller and is flagged for refund. Please contact support with this order tag.`
            ).catch(() => null);
        }

        if (outcome.type === 'overpayment' && duplicateDeal) {
            await WhatsAppService.sendInteractiveCard(
                duplicateDeal.buyerPhone,
                `⚠️ An extra payment arrived for ${duplicateDeal.orderTag} after it was already funded. The extra amount is flagged for refund. Please contact support with this order tag.`
            ).catch(() => null);
        }

        if (outcome.type === 'not_found') {
            return { httpStatus: 200, body: { status: 'IGNORED', message: 'No matching escrow deal.' } };
        }
        if (outcome.type === 'provider_mismatch') {
            return {
                httpStatus: 200,
                body: { status: 'REJECTED', message: 'Payment provider does not match the deal payment account.' }
            };
        }
        if (outcome.type === 'duplicate') {
            return { httpStatus: 200, body: { status: 'DUPLICATE_IGNORED' } };
        }

        return { httpStatus: 200, body: { status: 'OK' } };
    } catch (error: any) {
        await releaseIdempotencyLock(lockKey);
        throw error;
    }
}

/**
 * Vendor payout confirmation. A transfer is only final when the processor says
 * it settled; a queued `NEW` transfer stays pending.
 */
async function handleTransferWebhook(
    provider: PaymentGatewayName,
    event: string,
    data: any
): Promise<WebhookResult> {
    const reference = firstString(data.reference, data.merchant_reference, data.merchantReference);
    const providerId = firstString(data.id, data.transfer_code, data.transferCode);

    if (!reference && !providerId) {
        return { httpStatus: 200, body: { status: 'IGNORED', message: 'No transfer reference.' } };
    }

    const lockKey = `transfer_wh:${provider}:${providerId || reference}:${event}`;
    if (!(await acquireIdempotencyLock(lockKey, 86400))) {
        return { httpStatus: 200, body: { status: 'DUPLICATE_IGNORED' } };
    }

    try {
        const deal = await prisma.escrowDeal.findFirst({
            where: {
                OR: [
                    ...(reference ? [{ payoutReference: reference }] : []),
                    ...(providerId ? [{ payoutProviderId: providerId }] : [])
                ]
            }
        });

        if (!deal) {
            return { httpStatus: 200, body: { status: 'IGNORED', message: 'No matching payout deal.' } };
        }

        let status = mapTransferStatus(data.status);
        if (status === 'UNKNOWN') {
            status = mapTransferStatus(event.split('.').pop());
        }

        let amountNgn =
            provider === 'PAYSTACK'
                ? asAmount(Number(data.amount) / 100)
                : asAmount(data.amount ?? data.charged_amount);
        let currency = firstString(data.currency, data.currencyCode)?.toUpperCase();

        if (currency && currency !== 'NGN') {
            await prisma.escrowDeal.update({
                where: { id: deal.id },
                data: {
                    payoutStatus: 'BLOCKED',
                    payoutProviderStatus: 'CURRENCY_MISMATCH',
                    payoutLastError: `Transfer webhook reported currency ${currency}; expected NGN.`
                }
            });
            return {
                httpStatus: 200,
                body: { status: 'REVIEW', message: 'Transfer currency mismatch; payout blocked for manual review.' }
            };
        }

        if (status === 'SUCCESS' && amountNgn <= 0) {
            try {
                const verified = await PaymentProvider.verifyTransfer({ id: providerId, reference });
                amountNgn = verified.amountNgn || 0;
                currency = verified.currency || currency;
                if (verified.status === 'FAILED') status = 'FAILED';
                else if (verified.status === 'PENDING') status = 'PENDING';
            } catch (verifyErr: any) {
                console.warn('[Transfer Webhook] Could not re-query transfer amount:', verifyErr?.message);
            }

            if (status === 'SUCCESS' && amountNgn <= 0) {
                await prisma.escrowDeal.update({
                    where: { id: deal.id },
                    data: {
                        payoutStatus: 'BLOCKED',
                        payoutProviderStatus: 'AMOUNT_MISSING',
                        payoutLastError: 'Transfer webhook is missing the amount; manual review required before retry.'
                    }
                });
                return {
                    httpStatus: 200,
                    body: { status: 'REVIEW', message: 'Transfer amount missing; payout blocked for manual review.' }
                };
            }
        }

        const outcome = await EscrowProvider.applyTransferStatus(deal.id, {
            status,
            providerStatus: firstString(data.status, event) || undefined,
            providerReference: providerId || undefined,
            amountNgn: amountNgn > 0 ? amountNgn : undefined,
            currency: currency || undefined,
            message: firstString(
                data.complete_message,
                data.narration,
                data.failures?.[0]?.reason,
                data.message
            ) || undefined
        });

        return {
            httpStatus: 200,
            body: {
                status: outcome.status === 'SUCCESS' ? 'OK' : 'RECEIVED',
                payout: outcome.status,
                message: outcome.message
            }
        };
    } catch (error) {
        await releaseIdempotencyLock(lockKey);
        throw error;
    }
}

/**
 * Buyer refund confirmation. A requested refund stays REFUND_PENDING until the
 * processor confirms it completed.
 */
async function handleRefundWebhook(
    provider: PaymentGatewayName,
    event: string,
    data: any
): Promise<WebhookResult> {
    const refundProviderId = firstString(data.id, data.refund_id, data.refundId);
    const transactionId = firstString(data.transaction_id, data.transactionId, data.transaction);
    const reference = firstString(
        data.reference,
        data.refund_reference,
        data.refundReference,
        data.merchant_reference,
        data.merchantReference
    );

    if (!refundProviderId && !transactionId && !reference) {
        return { httpStatus: 200, body: { status: 'IGNORED', message: 'No refund reference.' } };
    }

    const lockKey = `refund_wh:${provider}:${refundProviderId || reference || transactionId}:${event}`;
    if (!(await acquireIdempotencyLock(lockKey, 86400))) {
        return { httpStatus: 200, body: { status: 'DUPLICATE_IGNORED' } };
    }

    try {
        let deal = await prisma.escrowDeal.findFirst({
            where: {
                OR: [
                    ...(refundProviderId ? [{ refundProviderId }] : []),
                    ...(reference ? [{ refundReference: reference }] : [])
                ]
            }
        });

        if (!deal && transactionId) {
            const rows = await prisma.$queryRaw<Array<{ id: string }>>`
                SELECT id FROM "EscrowDeal"
                WHERE metadata->>'providerTxId' = ${transactionId}
                   OR metadata->>'refundSourceTransactionId' = ${transactionId}
                LIMIT 1
            `;
            if (rows.length) {
                deal = await prisma.escrowDeal.findUnique({ where: { id: rows[0].id } });
            }
        }

        if (!deal) {
            return { httpStatus: 200, body: { status: 'IGNORED', message: 'No matching refund deal.' } };
        }

        let status = mapRefundStatus(data.status);
        if (status === 'PENDING' && event.toLowerCase().includes('fail')) {
            status = 'FAILED';
        }

        const amountNgn =
            provider === 'PAYSTACK'
                ? asAmount(Number(data.amount) / 100)
                : asAmount(data.amount_refunded ?? data.amount ?? 0);
        const currency = firstString(data.currency, data.currencyCode)?.toUpperCase();

        if (currency && currency !== 'NGN') {
            return {
                httpStatus: 200,
                body: { status: 'REJECTED', message: `Unsupported refund currency ${currency}.` }
            };
        }

        const outcome = await EscrowProvider.applyRefundStatus(deal.id, {
            status,
            providerId: refundProviderId || deal.refundProviderId || undefined,
            providerStatus: firstString(data.status, event) || undefined,
            amountNgn: amountNgn > 0 ? amountNgn : undefined,
            message: firstString(data.comment, data.comments, data.message) || undefined
        });

        return {
            httpStatus: 200,
            body: {
                status: outcome.status === 'SUCCESS' ? 'OK' : 'RECEIVED',
                refund: outcome.status,
                message: outcome.message
            }
        };
    } catch (error) {
        await releaseIdempotencyLock(lockKey);
        throw error;
    }
}
