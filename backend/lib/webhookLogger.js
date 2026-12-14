const prisma = require('@/lib/prisma');

/**
 * Logs an incoming webhook event to the database for replay and debugging.
 * This is fire-and-forget — it should NEVER block or crash the webhook handler.
 *
 * @param {'FLUTTERWAVE'|'MONNIFY'|'VTPASS'} source - The payment provider
 * @param {object} payload - The full raw webhook body
 * @param {string} [eventType] - e.g., "charge.completed"
 * @param {string} [reference] - The tx_ref or payment reference
 * @returns {Promise<string|null>} The WebhookEvent ID, or null on failure
 */
const logWebhookEvent = async (source, payload, eventType = null, reference = null) => {
    try {
        const event = await prisma.webhookEvent.create({
            data: {
                source,
                eventType,
                reference,
                status: 'RECEIVED',
                payload: payload || {},
            }
        });
        return event.id;
    } catch (err) {
        console.error(`[WebhookLogger] Failed to log ${source} event:`, err.message);
        return null;
    }
};

/**
 * Updates the status of a previously logged webhook event.
 *
 * @param {string} eventId - The WebhookEvent ID
 * @param {'PROCESSED'|'FAILED'|'DUPLICATE'} status
 * @param {string} [error] - Error message if status is FAILED
 */
const updateWebhookEvent = async (eventId, status, error = null) => {
    if (!eventId) return;
    try {
        await prisma.webhookEvent.update({
            where: { id: eventId },
            data: {
                status,
                error,
                processedAt: new Date(),
            }
        });
    } catch (err) {
        console.error(`[WebhookLogger] Failed to update event ${eventId}:`, err.message);
    }
};

module.exports = { logWebhookEvent, updateWebhookEvent };
