/* eslint-disable no-console */
/**
 * SecureShip payment state-machine smoke test.
 *
 * Runs against an ISOLATED Postgres schema (never the production schema) and
 * mocks only the external Flutterwave HTTP calls. All escrow, webhook, ledger,
 * idempotency, payout and refund logic is the real compiled code.
 *
 * Usage (from backend/):
 *   $env:SMOKE_DATABASE_URL="postgresql://.../neondb?sslmode=require&schema=secureship_smoke"
 *   node scripts/payment-smoke.cjs
 */

const assert = require('node:assert/strict');
require('dotenv').config();

const { URL } = require('node:url');

const smokeSchema = process.env.SMOKE_SCHEMA || 'secureship_smoke';

if (!process.env.SMOKE_DATABASE_URL) {
    console.error('SMOKE_DATABASE_URL is required. Refusing to run against the main database.');
    process.exit(1);
}

function smokeSchemaOf(url) {
    try {
        return new URL(url).searchParams.get('schema') || '';
    } catch {
        return '';
    }
}

if (smokeSchemaOf(process.env.SMOKE_DATABASE_URL) !== smokeSchema) {
    console.error(
        `SMOKE_DATABASE_URL must set ?schema=${smokeSchema} (direct Neon host, not the pooler).`
    );
    process.exit(1);
}

process.env.DATABASE_URL = process.env.SMOKE_DATABASE_URL;
// Force the Redis idempotency helper onto its safe DB fallback so the test is
// self-contained. Duplicate protection is still exercised through DB state.
process.env.REDIS_URL = process.env.SMOKE_REDIS_URL || 'redis://127.0.0.1:1';
process.env.PAYMENT_PROVIDER = 'FLUTTERWAVE';
process.env.NODE_ENV = 'production';

const prisma = require('../dist/lib/prisma').default;
const { PaymentProvider, mapTransferStatus, mapRefundStatus } = require('../dist/services/paymentProvider');
const { EscrowProvider } = require('../dist/services/escrowProvider');
// Redis is only a fast-path lock in production; the database state machine is
// authoritative. Disable it for this self-contained test so an unavailable
// local Redis cannot stall the run.
const redis = require('../dist/lib/redis');
redis.acquireIdempotencyLock = async () => true;
redis.releaseIdempotencyLock = async () => {};
const { ingestPaymentWebhook } = require('../dist/api/v1/webhook/webhookController');
const { WhatsAppService } = require('../dist/services/whatsappService');
const { verifyPaymentSignature } = require('../dist/middleware/webhookSecurity');
const {
    notifyVendorOrderReceived,
    notifyVendorPaymentReceived
} = require('../dist/services/orderNotificationService');

// ---------------------------------------------------------------------------
// Mocked external processor + WhatsApp
// ---------------------------------------------------------------------------

const sentWhatsApp = [];
WhatsAppService.sendInteractiveCard = async (to, body, buttons = []) => {
    sentWhatsApp.push({ to, body, buttons });
    return { messageId: `smoke-${sentWhatsApp.length}` };
};

Object.defineProperty(PaymentProvider, 'activeProvider', {
    configurable: true,
    get: () => 'FLUTTERWAVE'
});

const verificationByReference = new Map();
PaymentProvider.verifyTransaction = async (_provider, reference) => {
    const verification = verificationByReference.get(String(reference));
    if (!verification) throw new Error(`No mocked verification for ${reference}`);
    return verification;
};

let payoutMode = 'PENDING';
PaymentProvider.disbursePayout = async (_recipient, amount, reference) => {
    if (reference.includes('FAIL')) {
        return {
            success: false,
            transferReference: reference,
            status: 'FAILED',
            providerStatus: 'FAILED',
            message: 'Simulated processor rejection'
        };
    }
    if (payoutMode === 'SUCCESS' || reference.includes('PAYSUCCESS')) {
        return {
            success: true,
            transferReference: reference,
            status: 'SUCCESS',
            providerStatus: 'SUCCESSFUL',
            providerReference: `FLW-TRANSFER-${reference}`
        };
    }
    return {
        success: false,
        transferReference: reference,
        status: 'PENDING',
        providerStatus: 'NEW',
        providerReference: `FLW-TRANSFER-${reference}`,
        message: 'Transfer queued'
    };
};

PaymentProvider.verifyTransfer = async () => ({ status: 'UNKNOWN' });
PaymentProvider.findRefundForTransaction = async () => null;
PaymentProvider.refundTransaction = async (_provider, _txId, amount, refundReference) => {
    if (refundReference.includes('FAIL')) {
        return {
            status: 'FAILED',
            refundReference,
            providerStatus: 'failed',
            amountNgn: amount,
            message: 'Simulated refund rejection'
        };
    }
    return {
        status: 'PENDING',
        refundReference,
        providerId: `REF-${refundReference}`,
        providerStatus: 'pending',
        amountNgn: amount,
        message: 'Refund submitted'
    };
};
PaymentProvider.verifyRefund = async () => ({ status: 'PENDING' });

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const buyerPhone = '0809' + String(Date.now()).slice(-7);
const sellerPhone = '0808' + String(Date.now()).slice(-7);
const sellerNoBankPhone = '0807' + String(Date.now()).slice(-7);
let tagCounter = 0;
let dealCounter = 0;

function nextTag() {
    tagCounter += 1;
    return `#SS-SMK${tagCounter}${runId.slice(-3).toUpperCase()}`;
}

function nextReference(label) {
    dealCounter += 1;
    return `ESC-SMOKE-${runId}-${dealCounter}-${label}`.toUpperCase();
}

function callWebhook(provider, body) {
    return new Promise((resolve, reject) => {
        const req = { paymentProvider: provider, body };
        const res = {
            statusCode: 200,
            status(code) {
                this.statusCode = code;
                return this;
            },
            json(payload) {
                resolve({ statusCode: this.statusCode, body: payload });
                return this;
            }
        };
        Promise.resolve(ingestPaymentWebhook(req, res)).catch(reject);
    });
}

function callMiddleware(headers, rawBody = Buffer.from('{}')) {
    return new Promise((resolve) => {
        const req = { headers, rawBody };
        let nextCalled = false;
        const res = {
            statusCode: 200,
            status(code) {
                this.statusCode = code;
                return this;
            },
            json(payload) {
                resolve({ statusCode: this.statusCode, body: payload, nextCalled });
                return this;
            }
        };
        verifyPaymentSignature(req, res, () => {
            nextCalled = true;
            resolve({ statusCode: 200, body: { status: 'NEXT' }, nextCalled });
        });
    });
}

async function createUser(kind, phone) {
    return prisma.user.create({
        data: {
            username: `smoke_${kind}_${runId}`,
            email: `smoke_${kind}_${runId}@example.test`,
            phone,
            passwordHash: 'smoke-test-not-a-real-hash',
            tier: kind === 'seller' ? 'VENDOR' : 'BUYER'
        }
    });
}

async function createVendor(user, phone, withBank = true) {
    return prisma.vendorProfile.create({
        data: {
            userId: user.id,
            vendorCode: `SMOKE-${runId}-${phone}`,
            businessName: 'Smoke Test Vendor',
            phone,
            bankCode: withBank ? '044' : null,
            bankName: withBank ? 'Access Bank' : null,
            accountNumber: withBank ? '0123456789' : null,
            resolvedAccountName: withBank ? 'Smoke Test Vendor' : null
        }
    });
}

async function createDeal(options) {
    const reference = options.reference || nextReference('DEAL');
    const deal = await prisma.escrowDeal.create({
        data: {
            reference,
            orderTag: nextTag(),
            buyerPhone,
            sellerPhone: options.sellerPhone || sellerPhone,
            buyerId: options.buyerId || null,
            sellerId: options.sellerId || null,
            itemTitle: 'Smoke test item',
            category: 'GENERAL',
            status: options.status || 'PENDING_FUNDING',
            itemAmount: options.itemAmount ?? 1000,
            deliveryFee: options.deliveryFee ?? 0,
            platformFee: options.platformFee ?? 100,
            totalAmount: options.totalAmount ?? 1100,
            amountFunded: options.amountFunded ?? 0,
            paymentProvider: options.paymentProvider ?? 'FLUTTERWAVE',
            externalReference: `EXT-${reference}`,
            releasePinHash: options.releasePinHash || null,
            payoutStatus: options.payoutStatus || 'NOT_STARTED',
            payoutReference: options.payoutReference || null,
            payoutAmount: options.payoutAmount ?? null,
            refundStatus: options.refundStatus || 'NONE',
            refundReference: options.refundReference || null,
            refundAmount: options.refundAmount ?? null,
            metadata: options.metadata || null
        }
    });
    return deal;
}

function mockCollection(reference, amountNgn, providerId, currency = 'NGN') {
    verificationByReference.set(reference, {
        verified: true,
        providerStatus: 'successful',
        amountNgn,
        currency,
        txRef: reference,
        flwRef: `FLW-${providerId}`,
        providerId
    });
}

async function assertSmokeSchema() {
    const rows = await prisma.$queryRawUnsafe('SELECT current_schema() AS schema');
    const current = rows && rows[0] ? rows[0].schema : null;
    if (current !== smokeSchema) {
        throw new Error(
            `Refusing to run: connected schema is "${current}", expected "${smokeSchema}".`
        );
    }
}

async function cleanup() {
    await assertSmokeSchema();
    const oldDeals = await prisma.escrowDeal.findMany({
        where: { reference: { startsWith: 'ESC-SMOKE-' } },
        select: { id: true }
    });
    const ids = oldDeals.map((deal) => deal.id);
    if (ids.length) {
        await prisma.ledgerEntry.deleteMany({ where: { dealId: { in: ids } } });
        const disputes = await prisma.dispute.findMany({
            where: { dealId: { in: ids } },
            select: { id: true }
        });
        if (disputes.length) {
            await prisma.disputeEvidence.deleteMany({
                where: { disputeId: { in: disputes.map((dispute) => dispute.id) } }
            });
            await prisma.dispute.deleteMany({
                where: { id: { in: disputes.map((dispute) => dispute.id) } }
            });
        }
        await prisma.escrowDeal.deleteMany({ where: { id: { in: ids } } });
    }
    await prisma.user.deleteMany({ where: { username: { startsWith: 'smoke_' } } });
    await prisma.$executeRawUnsafe(
        `DELETE FROM "WebhookLog" WHERE payload::text LIKE '%ESC-SMOKE-%'`
    );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

async function run() {
    await assertSmokeSchema();
    const buyer = await createUser('buyer', buyerPhone);
    const seller = await createUser('seller', sellerPhone);
    const sellerNoBank = await createUser('seller_nobank', sellerNoBankPhone);
    await createVendor(seller, sellerPhone, true);
    await createVendor(sellerNoBank, sellerNoBankPhone, false);

    // 1. Underpayment -> partial, duplicate ignored, balance settles.
    {
        const deal = await createDeal({ buyerId: buyer.id, sellerId: seller.id });
        mockCollection(deal.reference, 500, 1001);
        let result = await callWebhook('FLUTTERWAVE', {
            event: 'charge.completed',
            data: { id: 1001, tx_ref: deal.reference, amount: 500, currency: 'NGN', status: 'successful' }
        });
        assert.equal(result.statusCode, 200);
        let current = await prisma.escrowDeal.findUnique({ where: { id: deal.id } });
        assert.equal(current.status, 'PARTIALLY_FUNDED');
        assert.equal(Number(current.amountFunded), 500);
        console.log('PASS: underpayment records PARTIALLY_FUNDED');

        result = await callWebhook('FLUTTERWAVE', {
            event: 'charge.completed',
            data: { id: 1001, tx_ref: deal.reference, amount: 500, currency: 'NGN', status: 'successful' }
        });
        assert.equal(result.body.status, 'DUPLICATE_IGNORED');
        current = await prisma.escrowDeal.findUnique({ where: { id: deal.id } });
        assert.equal(Number(current.amountFunded), 500);
        console.log('PASS: duplicate transaction does not double-credit');

        mockCollection(deal.reference, 600, 1002);
        result = await callWebhook('FLUTTERWAVE', {
            event: 'charge.completed',
            data: { id: 1002, tx_ref: deal.reference, amount: 600, currency: 'NGN', status: 'successful' }
        });
        assert.equal(result.body.status, 'OK');
        current = await prisma.escrowDeal.findUnique({ where: { id: deal.id } });
        assert.equal(current.status, 'SETTLED_LOCKED');
        assert.equal(Number(current.amountFunded), 1100);
        assert.ok(current.releasePinHash);
        const orderReceivedNotices = sentWhatsApp.filter(
            (message) => message.to === sellerPhone && message.body.includes('Order Received & Paid')
        );
        assert.equal(orderReceivedNotices.length, 1);
        assert.ok(current.metadata.vendorPaymentNotifiedAt);
        console.log('PASS: balance settles at exact total and issues release PIN hash');

        result = await callWebhook('FLUTTERWAVE', {
            event: 'charge.completed',
            data: { id: 1002, tx_ref: deal.reference, amount: 600, currency: 'NGN', status: 'successful' }
        });
        assert.equal(result.body.status, 'DUPLICATE_IGNORED');
        current = await prisma.escrowDeal.findUnique({ where: { id: deal.id } });
        assert.equal(Number(current.amountFunded), 1100);
        const duplicateNotices = sentWhatsApp.filter(
            (message) => message.to === sellerPhone && message.body.includes('Order Received & Paid')
        );
        assert.equal(duplicateNotices.length, 1);
        const resent = await notifyVendorPaymentReceived(current);
        assert.equal(resent, false);
        const afterRetryNotices = sentWhatsApp.filter(
            (message) => message.to === sellerPhone && message.body.includes('Order Received & Paid')
        );
        assert.equal(afterRetryNotices.length, 1);
        console.log('PASS: duplicate settled webhook is ignored and vendor alert is sent once');
    }

    // 1b. Vendor order-received notification is idempotent per deal.
    {
        const deal = await createDeal({ buyerId: buyer.id, sellerId: seller.id });
        const first = await notifyVendorOrderReceived(deal);
        const second = await notifyVendorOrderReceived(deal);
        assert.equal(first, true);
        assert.equal(second, false);
        const current = await prisma.escrowDeal.findUnique({ where: { id: deal.id } });
        assert.ok(current.metadata.vendorOrderNotifiedAt);
        const notices = sentWhatsApp.filter(
            (message) => message.to === sellerPhone && message.body.includes(`New Order Received: ${deal.orderTag}`)
        );
        assert.equal(notices.length, 1);
        console.log('PASS: vendor order-received notification is not spammed');
    }

    // 2. Overpayment is capped; excess is flagged, not credited to escrow.
    {
        const deal = await createDeal({ buyerId: buyer.id, sellerId: seller.id });
        mockCollection(deal.reference, 1500, 1003);
        const result = await callWebhook('FLUTTERWAVE', {
            event: 'charge.completed',
            data: { id: 1003, tx_ref: deal.reference, amount: 1500, currency: 'NGN', status: 'successful' }
        });
        assert.equal(result.body.status, 'OK');
        const current = await prisma.escrowDeal.findUnique({ where: { id: deal.id } });
        assert.equal(current.status, 'SETTLED_LOCKED');
        assert.equal(Number(current.amountFunded), 1100);
        assert.equal(Number(current.metadata.overpayment), 400);
        console.log('PASS: overpayment is capped and flagged in metadata');
    }

    // 3. Non-NGN collection is rejected.
    {
        const deal = await createDeal({ buyerId: buyer.id, sellerId: seller.id });
        const result = await callWebhook('FLUTTERWAVE', {
            event: 'charge.completed',
            data: { id: 1004, tx_ref: deal.reference, amount: 1100, currency: 'USD', status: 'successful' }
        });
        assert.equal(result.body.status, 'REJECTED');
        const current = await prisma.escrowDeal.findUnique({ where: { id: deal.id } });
        assert.equal(current.status, 'PENDING_FUNDING');
        assert.equal(Number(current.amountFunded), 0);
        console.log('PASS: non-NGN collection is rejected');
    }

    // 4. Release PIN brute-force lockout.
    {
        const reference = nextReference('PINLOCK');
        const deal = await createDeal({
            reference,
            buyerId: buyer.id,
            sellerId: seller.id,
            status: 'SETTLED_LOCKED',
            amountFunded: 1100,
            releasePinHash: EscrowProvider.hashPin('4829', reference),
            payoutReference: `PAY-${reference}`,
            payoutAmount: 1000
        });
        let locked = false;
        for (let attempt = 0; attempt < 5; attempt += 1) {
            try {
                await EscrowProvider.releaseWithPin(reference, '0000');
            } catch (error) {
                if (error.code === 'PIN_LOCKED') locked = true;
            }
        }
        assert.equal(locked, true);
        const current = await prisma.escrowDeal.findUnique({ where: { id: deal.id } });
        assert.ok(current.releasePinLockedUntil);
        assert.equal(current.status, 'SETTLED_LOCKED');
        console.log('PASS: five wrong release PINs lock the deal');
    }

    // 5. Concurrent release authorizes exactly one payout.
    {
        const reference = nextReference('CONCURRENT');
        const deal = await createDeal({
            reference,
            buyerId: buyer.id,
            sellerId: seller.id,
            status: 'DISPATCHED',
            itemAmount: 1000,
            deliveryFee: 100,
            platformFee: 100,
            totalAmount: 1200,
            amountFunded: 1200,
            releasePinHash: EscrowProvider.hashPin('1234', reference),
            payoutReference: `PAY-${reference}`,
            payoutAmount: 1100
        });

        payoutMode = 'PENDING';
        const results = await Promise.allSettled([
            EscrowProvider.releaseWithPin(reference, '1234'),
            EscrowProvider.releaseWithPin(reference, '1234')
        ]);
        const fulfilled = results.filter((result) => result.status === 'fulfilled');
        assert.ok(fulfilled.length >= 1);
        let current = await prisma.escrowDeal.findUnique({ where: { id: deal.id } });
        assert.equal(current.status, 'RELEASE_PENDING');
        assert.equal(current.payoutStatus, 'PENDING');
        assert.equal(current.payoutAttempts, 1);
        console.log('PASS: concurrent release creates one payout attempt only');

        const transfer = await callWebhook('FLUTTERWAVE', {
            event: 'transfer.completed',
            data: {
                id: 9001,
                reference: `PAY-${reference}`,
                amount: 1100,
                currency: 'NGN',
                status: 'SUCCESSFUL'
            }
        });
        assert.equal(transfer.body.status, 'OK');
        current = await prisma.escrowDeal.findUnique({ where: { id: deal.id } });
        assert.equal(current.status, 'RELEASED');
        assert.equal(current.payoutStatus, 'SUCCESS');
        assert.ok(current.payoutReceiptNumber);
        assert.equal(current.payoutProviderId, '9001');

        const payouts = await prisma.ledgerEntry.count({
            where: { dealId: deal.id, type: 'SELLER_PAYOUT' }
        });
        const fees = await prisma.ledgerEntry.count({
            where: { dealId: deal.id, type: 'PLATFORM_FEE' }
        });
        assert.equal(payouts, 1);
        assert.equal(fees, 1);
        const vendor = await prisma.vendorProfile.findUnique({ where: { phone: sellerPhone } });
        assert.equal(vendor.completedDeals, 1);
        console.log('PASS: transfer webhook finalizes RELEASED + ledger exactly once');
    }

    // 6. Direct processor success finalizes immediately, and retries stay idempotent.
    {
        const reference = nextReference('PAYSUCCESS');
        const deal = await createDeal({
            reference,
            buyerId: buyer.id,
            sellerId: seller.id,
            status: 'RELEASE_PENDING',
            itemAmount: 1000,
            deliveryFee: 0,
            platformFee: 100,
            totalAmount: 1100,
            amountFunded: 1100,
            payoutStatus: 'NOT_STARTED',
            payoutReference: `PAY-${reference}`,
            payoutAmount: 1000
        });
        payoutMode = 'SUCCESS';
        const outcome = await EscrowProvider.processPayout(deal.id);
        assert.equal(outcome.status, 'SUCCESS');
        let current = await prisma.escrowDeal.findUnique({ where: { id: deal.id } });
        assert.equal(current.status, 'RELEASED');
        assert.equal(current.payoutStatus, 'SUCCESS');

        const duplicate = await callWebhook('FLUTTERWAVE', {
            event: 'transfer.completed',
            data: {
                id: 9002,
                reference: `PAY-${reference}`,
                amount: 1000,
                currency: 'NGN',
                status: 'SUCCESSFUL'
            }
        });
        assert.equal(duplicate.body.payout, 'SUCCESS');
        current = await prisma.escrowDeal.findUnique({ where: { id: deal.id } });
        const payouts = await prisma.ledgerEntry.count({
            where: { dealId: deal.id, type: 'SELLER_PAYOUT' }
        });
        assert.equal(payouts, 1);
        console.log('PASS: direct success + duplicate transfer webhook remain idempotent');
    }

    // 7. Processor failure keeps RELEASE_PENDING for safe reconciliation.
    {
        const reference = nextReference('FAIL');
        const deal = await createDeal({
            reference,
            buyerId: buyer.id,
            sellerId: seller.id,
            status: 'RELEASE_PENDING',
            itemAmount: 1000,
            deliveryFee: 0,
            platformFee: 100,
            totalAmount: 1100,
            amountFunded: 1100,
            payoutStatus: 'NOT_STARTED',
            payoutReference: `PAY-${reference}`,
            payoutAmount: 1000
        });
        payoutMode = 'PENDING';
        const outcome = await EscrowProvider.processPayout(deal.id);
        assert.equal(outcome.status, 'FAILED');
        const current = await prisma.escrowDeal.findUnique({ where: { id: deal.id } });
        assert.equal(current.status, 'RELEASE_PENDING');
        assert.equal(current.payoutStatus, 'FAILED');
        console.log('PASS: processor failure does not mark the deal released');
    }

    // 8. Missing seller bank details blocks payout instead of guessing.
    {
        const reference = nextReference('NOBANK');
        const deal = await createDeal({
            reference,
            buyerId: buyer.id,
            sellerId: sellerNoBank.id,
            sellerPhone: sellerNoBankPhone,
            status: 'RELEASE_PENDING',
            itemAmount: 1000,
            deliveryFee: 0,
            platformFee: 100,
            totalAmount: 1100,
            amountFunded: 1100,
            payoutStatus: 'NOT_STARTED',
            payoutReference: `PAY-${reference}`,
            payoutAmount: 1000
        });
        const outcome = await EscrowProvider.processPayout(deal.id);
        assert.equal(outcome.status, 'BLOCKED');
        const current = await prisma.escrowDeal.findUnique({ where: { id: deal.id } });
        assert.equal(current.status, 'RELEASE_PENDING');
        assert.equal(current.payoutStatus, 'BLOCKED');
        console.log('PASS: missing bank details blocks payout');
    }

    // 9. Refund request stays pending, then webhook finalizes REFUNDED.
    {
        const reference = nextReference('REFUND');
        const deal = await createDeal({
            reference,
            buyerId: buyer.id,
            sellerId: seller.id,
            status: 'REFUND_PENDING',
            amountFunded: 1100,
            refundStatus: 'PENDING',
            refundReference: `REF-${reference}`,
            refundAmount: 1100,
            metadata: { providerTxId: '5555', refundReason: 'Smoke refund' }
        });
        const refund = await EscrowProvider.processRefund(deal.id);
        assert.equal(refund.status, 'PENDING');
        let current = await prisma.escrowDeal.findUnique({ where: { id: deal.id } });
        assert.equal(current.status, 'REFUND_PENDING');
        assert.equal(current.refundStatus, 'PENDING');
        const providerId = current.refundProviderId;
        assert.ok(providerId);

        const webhook = await callWebhook('FLUTTERWAVE', {
            event: 'refund.completed',
            data: {
                id: providerId,
                transaction_id: '5555',
                status: 'completed',
                amount_refunded: 1100,
                currency: 'NGN'
            }
        });
        assert.equal(webhook.body.status, 'OK');
        current = await prisma.escrowDeal.findUnique({ where: { id: deal.id } });
        assert.equal(current.status, 'REFUNDED');
        assert.equal(current.refundStatus, 'SUCCESS');
        const ledger = await prisma.ledgerEntry.count({
            where: { dealId: deal.id, type: 'BUYER_REFUND' }
        });
        assert.equal(ledger, 1);
        console.log('PASS: refund stays pending until webhook confirms REFUNDED');
    }

    // 10. Refund processor rejection stays REFUND_PENDING.
    {
        const reference = nextReference('REFUNDFAIL');
        const deal = await createDeal({
            reference,
            buyerId: buyer.id,
            sellerId: seller.id,
            status: 'REFUND_PENDING',
            amountFunded: 1100,
            refundStatus: 'PENDING',
            refundReference: `REF-${reference}-FAIL`,
            refundAmount: 1100,
            metadata: { providerTxId: '5556', refundReason: 'Smoke failed refund' }
        });
        const refund = await EscrowProvider.processRefund(deal.id);
        assert.equal(refund.status, 'FAILED');
        const current = await prisma.escrowDeal.findUnique({ where: { id: deal.id } });
        assert.equal(current.status, 'REFUND_PENDING');
        assert.equal(current.refundStatus, 'FAILED');
        console.log('PASS: rejected refund does not mark the deal REFUNDED');
    }

    // 11. Strict webhook signatures.
    {
        const originalFlw = process.env.FLW_WEBHOOK_HASH;
        const originalPaystack = process.env.PAYSTACK_SECRET_KEY;
        const originalMonnify = process.env.MONNIFY_SECRET_KEY;
        try {
            delete process.env.FLW_WEBHOOK_HASH;
            let result = await callMiddleware({ 'verif-hash': 'anything' });
            assert.equal(result.statusCode, 503);
            console.log('PASS: unconfigured Flutterwave webhook secret is rejected');

            process.env.FLW_WEBHOOK_HASH = 'smoke-flw-secret';
            result = await callMiddleware({ 'verif-hash': 'wrong' });
            assert.equal(result.statusCode, 401);
            result = await callMiddleware({ 'verif-hash': 'smoke-flw-secret' });
            assert.equal(result.nextCalled, true);
            console.log('PASS: Flutterwave verif-hash is timing-safe enforced');

            process.env.PAYSTACK_SECRET_KEY = 'your_paystack_secret';
            result = await callMiddleware({ 'x-paystack-signature': 'deadbeef' });
            assert.equal(result.statusCode, 503);
            process.env.MONNIFY_SECRET_KEY = 'your_monnify_secret';
            result = await callMiddleware({ 'monnify-signature': 'deadbeef' });
            assert.equal(result.statusCode, 503);
            console.log('PASS: placeholder Paystack/Monnify secrets are rejected');
        } finally {
            if (originalFlw === undefined) delete process.env.FLW_WEBHOOK_HASH;
            else process.env.FLW_WEBHOOK_HASH = originalFlw;
            if (originalPaystack === undefined) delete process.env.PAYSTACK_SECRET_KEY;
            else process.env.PAYSTACK_SECRET_KEY = originalPaystack;
            if (originalMonnify === undefined) delete process.env.MONNIFY_SECRET_KEY;
            else process.env.MONNIFY_SECRET_KEY = originalMonnify;
        }
    }

    // 12. Pure status mappers cover provider vocabularies.
    {
        assert.equal(mapTransferStatus('SUCCESSFUL'), 'SUCCESS');
        assert.equal(mapTransferStatus('NEW'), 'PENDING');
        assert.equal(mapTransferStatus('FAILED'), 'FAILED');
        assert.equal(mapRefundStatus('completed-mpgs'), 'SUCCESS');
        assert.equal(mapRefundStatus('pending'), 'PENDING');
        assert.equal(mapRefundStatus('failed'), 'FAILED');
        console.log('PASS: transfer/refund status mappers');
    }
}

(async () => {
    let exitCode = 0;
    try {
        await cleanup();
        await run();
        console.log('\nALL PAYMENT SMOKE TESTS PASSED');
    } catch (error) {
        exitCode = 1;
        console.error('\nSMOKE TEST FAILURE');
        console.error(error);
    } finally {
        try {
            await cleanup();
        } catch (cleanupError) {
            console.error('Cleanup warning:', cleanupError?.message);
        }
        await prisma.$disconnect().catch(() => null);
        process.exit(exitCode);
    }
})();
