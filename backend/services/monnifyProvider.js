/**
 * Monnify Payment Integration Service
 * Handles Bearer Token generation, Transaction Initialization, and Verification.
 */

const axios = require('../lib/providerClient');

const MONNIFY_API_KEY = process.env.MONNIFY_API_KEY;
const MONNIFY_SECRET_KEY = process.env.MONNIFY_SECRET_KEY;
const MONNIFY_CONTRACT_CODE = process.env.MONNIFY_CONTRACT_CODE;
const MONNIFY_BASE_URL = process.env.MONNIFY_BASE_URL || 'https://api.monnify.com';

// if (process.env.NODE_ENV === 'production' && MONNIFY_BASE_URL.includes('sandbox')) {
//     throw new Error('FATAL: Using sandbox Monnify URL in production!');
// }

let cachedToken = null;
let tokenExpiry = null;

/**
 * Helper: Get Access Token (Bearer)
 */
const getAccessToken = async () => {
    if (cachedToken && tokenExpiry && Date.now() < (tokenExpiry - 60000)) {
        return cachedToken;
    }

    const auth = Buffer.from(`${MONNIFY_API_KEY}:${MONNIFY_SECRET_KEY}`).toString('base64');

    const response = await fetch(`${MONNIFY_BASE_URL}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Authorization': `Basic ${auth}` }
    });

    const json = await response.json();

    if (!response.ok || !json.requestSuccessful) {
        throw new Error(`Monnify Auth Failed: ${json.responseMessage}`);
    }

    cachedToken = json.responseBody.accessToken;
    tokenExpiry = Date.now() + (json.responseBody.expiresIn * 1000);

    return cachedToken;
};

/**
 * Helper: Fetch with Exponential Backoff
 */
const fetchWithRetry = async (url, options, retries = 3, backoff = 1000) => {
    try {
        const response = await fetch(url, options);
        if (!response.ok && response.status >= 500 && retries > 0) {
            await new Promise(r => setTimeout(r, backoff));
            return fetchWithRetry(url, options, retries - 1, backoff * 2);
        }
        return response;
    } catch (e) {
        if (retries > 0) {
            await new Promise(r => setTimeout(r, backoff));
            return fetchWithRetry(url, options, retries - 1, backoff * 2);
        }
        throw e;
    }
};

/**
 * Initialize Transaction
 */
const initializePayment = async (userId, amount, email, fullName) => {
    const token = await getAccessToken();
    const paymentReference = `FUND-MNFY-${Date.now()}-${userId}`;

    const baseUrl = (process.env.FRONTEND_URL || '').replace(/\/$/, '');

    const response = await axios.post(`${MONNIFY_BASE_URL}/api/v1/merchant/transactions/init-transaction`, {
        amount: Number(amount),
        customerEmail: email,
        customerName: fullName,
        paymentReference: paymentReference,
        paymentDescription: "Wallet Top-up",
        currencyCode: "NGN",
        contractCode: MONNIFY_CONTRACT_CODE,
        redirectUrl: `${baseUrl}/dashboard`,
        paymentMethods: ["ACCOUNT_TRANSFER"]
    }, {
        headers: { 'Authorization': `Bearer ${token}` }
    });

    const json = response.data;

    if (!json.requestSuccessful) {
        throw new Error(json.responseMessage || "Monnify initialization failed");
    }

    return {
        link: json.responseBody.checkoutUrl,
        tx_ref: json.responseBody.paymentReference,
        transactionReference: json.responseBody.transactionReference
    };
};

/**
 * Verify Transaction by Payment Reference
 */
const verifyTransaction = async (paymentReference) => {
    if (!paymentReference) throw new Error("Payment reference is required");

    const token = await getAccessToken();

    const response = await axios.get(`${MONNIFY_BASE_URL}/api/v2/merchant/transactions/query`, {
        params: { paymentReference },
        headers: { 'Authorization': `Bearer ${token}` }
    });

    const json = response.data;

    if (!json.requestSuccessful) {
        const error = new Error(json.responseMessage || "Verification failed");
        error.status = 404;
        throw error;
    }
    // ...

    const body = json.responseBody;

    // Normalize response to match our internal standard
    return {
        status: body.paymentStatus === 'PAID' ? 'successful' : body.paymentStatus.toLowerCase(),
        amount: body.amountPaid,
        currency: body.currency,
        id: body.transactionReference,
        customer: body.customer,
        paymentMethod: body.paymentMethod
    };
};

/**
 * Create Dedicated Virtual Account (Reserved Account)
 * @param {object} params - { email, bvn, phoneNumber, fullName, userId }
 */
const createVirtualAccount = async (params) => {
    const { email, bvn, nin, fullName, userId } = params;
    const token = await getAccessToken();

    const accountReference = `VA-REF-${Date.now()}-${userId}`;

    const payload = {
        accountReference: accountReference,
        accountName: fullName,
        currencyCode: "NGN",
        contractCode: MONNIFY_CONTRACT_CODE,
        customerEmail: email,
        customerName: fullName,
        getAllAvailableBanks: true
    };

    if (nin) {
        payload.nin = nin;
    } else if (bvn) {
        payload.bvn = bvn;
    }

    try {
        const response = await axios.post(`${MONNIFY_BASE_URL}/api/v2/bank-transfer/reserved-accounts`, payload, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        const json = response.data;

        if (!json.requestSuccessful) {
            console.error(`[Monnify Error] ${json.responseMessage}`);
            throw new Error(json.responseMessage || "Monnify Reserved Account creation failed");
        }

        const body = json.responseBody;
        const primaryAccount = body.accounts[0];

        return {
            account_number: primaryAccount.accountNumber,
            bank_name: primaryAccount.bankName,
            bank_code: primaryAccount.bankCode,
            account_name: body.accountName,
            order_ref: body.accountReference,
            note: body.customerName
        };
    } catch (err) {
        if (err.response && err.response.data) {
            const monnifyMsg = err.response.data.responseMessage || err.response.data.message || JSON.stringify(err.response.data);
            console.error(`[Monnify Reserved Account Error ${err.response.status}]:`, monnifyMsg);
            throw new Error(monnifyMsg);
        }
        console.error(`[Monnify Error]:`, err.message);
        throw err;
    }
};

/**
 * Create Dynamic Account for one-time payments (e.g., Flights)
 */
const createDynamicAccount = async (amount, customerName, customerEmail, paymentReference, paymentDescription = "Flight Payment") => {

    console.log("amount", amount);
    console.log("customerName", customerName);
    console.log("customerEmail", customerEmail);
    console.log("paymentReference", paymentReference);
    console.log("paymentDescription", paymentDescription);

    const token = await getAccessToken();


    // Step 1: Initialize the Transaction
    const initResponse = await axios.post(`${MONNIFY_BASE_URL}/api/v1/merchant/transactions/init-transaction`, {
        amount: Number(amount),
        customerName: customerName || "Customer",
        customerEmail,
        paymentReference,
        paymentDescription,
        currencyCode: "NGN",
        contractCode: MONNIFY_CONTRACT_CODE,
        paymentMethods: ["ACCOUNT_TRANSFER"]
    }, {
        headers: { 'Authorization': `Bearer ${token}` }
    });



    const initJson = initResponse.data;

    console.log("initJson", initJson);

    if (!initJson.requestSuccessful) {
        throw new Error(initJson.responseMessage || "Monnify initialization failed");
    }

    const transactionReference = initJson.responseBody.transactionReference;

    // Step 2: Get the Dynamic Account
    const bankResponse = await axios.post(`${MONNIFY_BASE_URL}/api/v1/merchant/bank-transfer/init-payment`, {
        transactionReference
    }, {
        headers: { 'Authorization': `Bearer ${token}` }
    });

    const bankJson = bankResponse.data;
    if (!bankJson.requestSuccessful) {
        throw new Error(bankJson.responseMessage || "Monnify dynamic account creation failed");
    }

    const body = bankJson.responseBody;

    return {
        ...bankJson.responseBody,
        transactionReference,
        paymentReference
    };
};

/**
 * Refund a completed collection. Monnify expects the original transaction
 * reference and a unique refund reference; the refund is asynchronous.
 */
const refundTransaction = async (transactionReference, amount, refundReference, refundReason) => {
    const token = await getAccessToken();
    const response = await axios.post(
        `${MONNIFY_BASE_URL}/api/v1/refunds`,
        {
            transactionReference,
            refundAmount: amount,
            refundReference,
            refundReason
        },
        { headers: { Authorization: `Bearer ${token}` } }
    );

    const body = response.data;
    if (!body.requestSuccessful) {
        throw new Error(body.responseMessage || 'Monnify refund failed');
    }
    return body.responseBody || {};
};

const verifyRefund = async (refundReference) => {
    const token = await getAccessToken();
    const response = await axios.get(
        `${MONNIFY_BASE_URL}/api/v1/refunds/${encodeURIComponent(refundReference)}`,
        { headers: { Authorization: `Bearer ${token}` } }
    );

    const body = response.data;
    if (!body.requestSuccessful) {
        throw new Error(body.responseMessage || 'Monnify refund lookup failed');
    }
    return body.responseBody || {};
};

module.exports = {
    initializePayment,
    verifyTransaction,
    createVirtualAccount,
    createDynamicAccount,
    refundTransaction,
    verifyRefund
};