import axios from 'axios';
import { logger } from '@/lib/logger';
import { VendorProvider } from '@/services/vendorProvider';

const GRAPH_VERSION = 'v21.0';

export interface ListSection {
    title: string;
    rows: Array<{ id: string; title: string; description?: string }>;
}

let wwebClient: any = null;

export function setWhatsAppWebClient(client: any) {
    wwebClient = client;
}

export function getWhatsAppWebClient() {
    return wwebClient;
}

const WWEB_SEND_TIMEOUT_MS = 20000;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => {
        if (timer) clearTimeout(timer);
    });
}

function buildJidCandidates(phoneOrJid: string): string[] {
    const trimmed = String(phoneOrJid || '').trim();
    if (!trimmed) return [];
    if (trimmed.includes('@')) return [trimmed];
    const digits = trimmed.replace(/\D/g, '');
    if (!digits) return [];
    const normalized = digits.startsWith('0') && digits.length === 11 ? `234${digits.slice(1)}` : digits;
    // Nigerian phone numbers are sent to @c.us. WhatsApp Web also delivers
    // messages from opaque numeric @lid ids; stored ids can lose the suffix,
    // so try @lid first for those and keep @c.us as a fallback.
    if (/^234[789]\d{9}$/.test(normalized)) return [`${normalized}@c.us`];
    return [`${digits}@lid`, `${normalized}@c.us`];
}

export class WhatsAppService {
    private static get phoneNumberId(): string | undefined {
        return process.env.WHATSAPP_PHONE_NUMBER_ID;
    }

    private static get accessToken(): string | undefined {
        return process.env.WHATSAPP_ACCESS_TOKEN;
    }

    private static async postGraphMessage(payload: Record<string, any>): Promise<{ messageId?: string; simulated?: boolean }> {
        const token = this.accessToken;
        const phoneId = this.phoneNumberId;

        if (!token || !phoneId || token.includes('your_')) {
            logger.info('WhatsApp message simulated (no WhatsApp Web or Meta Cloud credentials)', {
                to: payload.to,
                type: payload.type,
                preview: payload.text?.body || payload.interactive?.body?.text
            });
            return { messageId: `wamid.sim.${Date.now()}`, simulated: true };
        }

        const response = await axios.post(
            `https://graph.facebook.com/${GRAPH_VERSION}/${phoneId}/messages`,
            payload,
            {
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                timeout: 15000
            }
        );

        return { messageId: response.data?.messages?.[0]?.id };
    }

    /**
     * Whether a Meta-approved seller onboarding template is fully configured.
     * When it is not, the WhatsApp interactive card carries the onboarding link.
     */
    static hasSellerOnboardingTemplate(): boolean {
        const templateName = process.env.WHATSAPP_SELLER_INVITE_TEMPLATE;
        return Boolean(
            templateName &&
                this.accessToken &&
                this.phoneNumberId &&
                !this.accessToken.includes('your_')
        );
    }

    /**
     * Send a message via whatsapp-web.js (primary) or Meta Cloud API (fallback)
     */
    static async sendSellerOnboardingTemplate(
        to: string,
        buyerPhone: string,
        itemTitle: string,
        amount: number
    ): Promise<{ messageId?: string; simulated?: boolean }> {
        const templateName = process.env.WHATSAPP_SELLER_INVITE_TEMPLATE;
        if (templateName && this.accessToken && this.phoneNumberId && !this.accessToken.includes('your_')) {
            const payload = {
                messaging_product: 'whatsapp',
                to,
                type: 'template',
                template: {
                    name: templateName,
                    language: { code: process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en' },
                    components: [{
                        type: 'body',
                        parameters: [
                            { type: 'text', text: buyerPhone },
                            { type: 'text', text: `₦${amount.toLocaleString()}` },
                            { type: 'text', text: itemTitle }
                        ]
                    }]
                }
            };
            return this.postGraphMessage(payload);
        }

        return this.sendInteractiveCard(
            to,
            `Hi! ${buyerPhone} wants to pay ₦${amount.toLocaleString()} for ${itemTitle} via SecureShip Escrow. Tap this link to confirm and link your payout bank:\n${VendorProvider.buildSellerOnboardingLink()}`
        );
    }

    static async sendInteractiveCard(
        to: string,
        bodyText: string,
        buttons: Array<{ id: string; title: string }> = []
    ): Promise<{ messageId?: string; simulated?: boolean }> {
        if (wwebClient) {
            let text = bodyText;
            if (buttons.length > 0) {
                text += '\n\n' + buttons.map((b, i) => `${i + 1}. ${b.title}`).join('\n');
            }
            const candidates = buildJidCandidates(to);
            let lastError: any = null;
            for (const candidate of candidates) {
                try {
                    let jid = candidate;
                    if (
                        jid.endsWith('@c.us') &&
                        !String(to).includes('@') &&
                        typeof wwebClient.getNumberId === 'function'
                    ) {
                        try {
                            const resolved = await withTimeout(
                                Promise.resolve(wwebClient.getNumberId(jid.replace('@c.us', ''))).catch(() => null),
                                10000,
                                'whatsapp-web.js getNumberId'
                            );
                            if (resolved?._serialized) {
                                jid = resolved._serialized;
                            }
                        } catch {
                            // keep the @c.us candidate when lookup fails
                        }
                    }
                    // Disable link previews: whatsapp-web.js can hang/fail inside
                    // WAWebLinkPreviewChatAction when sending messages that contain URLs.
                    const sent = await withTimeout(
                        Promise.resolve(wwebClient.sendMessage(jid, text, { linkPreview: false })),
                        WWEB_SEND_TIMEOUT_MS,
                        'whatsapp-web.js sendMessage'
                    );
                    if (!sent) {
                        logger.warn('whatsapp-web.js sendMessage returned no message', { to, jid });
                        continue;
                    }
                    return { messageId: sent?.id?._serialized };
                } catch (error: any) {
                    lastError = error;
                    logger.warn('whatsapp-web.js send attempt failed', {
                        to,
                        jid: candidate,
                        error: error?.message
                    });
                }
            }
            if (lastError) {
                logger.error('whatsapp-web.js send error', lastError, {
                    to,
                    error: lastError?.message,
                    stack: lastError?.stack
                });
            }
            return {};
        }

        const payload =
            buttons.length > 0
                ? {
                      messaging_product: 'whatsapp',
                      to,
                      type: 'interactive',
                      interactive: {
                          type: 'button',
                          body: { text: bodyText },
                          action: {
                              buttons: buttons.slice(0, 3).map((b) => ({
                                  type: 'reply',
                                  reply: { id: b.id, title: b.title.slice(0, 20) }
                              }))
                          }
                      }
                  }
                : {
                      messaging_product: 'whatsapp',
                      to,
                      type: 'text',
                      text: { body: bodyText }
                  };

        return this.postGraphMessage(payload);
    }

    /**
     * Send an interactive list (formatted as clean numbered sections on whatsapp-web.js)
     */
    static async sendInteractiveList(
        to: string,
        headerText: string,
        bodyText: string,
        buttonText: string,
        sections: ListSection[],
        footerText?: string
    ): Promise<{ messageId?: string; simulated?: boolean }> {
        if (wwebClient) {
            const lines: string[] = [`*${headerText}*`, '', bodyText, ''];
            for (const sec of sections) {
                lines.push(`*${sec.title}*`);
                sec.rows.forEach((r, idx) => {
                    lines.push(`${idx + 1}. ${r.title}${r.description ? ` — ${r.description}` : ''}`);
                });
                lines.push('');
            }
            if (footerText) lines.push(`_${footerText}_`);
            return this.sendInteractiveCard(to, lines.join('\n'));
        }

        const payload = {
            messaging_product: 'whatsapp',
            to,
            type: 'interactive',
            interactive: {
                type: 'list',
                header: { type: 'text', text: headerText.slice(0, 60) },
                body: { text: bodyText },
                ...(footerText ? { footer: { text: footerText.slice(0, 60) } } : {}),
                action: {
                    button: buttonText.slice(0, 20),
                    sections: sections.slice(0, 10).map((s) => ({
                        title: s.title.slice(0, 24),
                        rows: s.rows.slice(0, 10).map((r) => ({
                            id: r.id,
                            title: r.title.slice(0, 24),
                            ...(r.description ? { description: r.description.slice(0, 72) } : {})
                        }))
                    }))
                }
            }
        };

        return this.postGraphMessage(payload);
    }

    /**
     * Download forwarded receipt/evidence media bytes (Meta Media API fallback; whatsapp-web.js downloads inline)
     */
    static async downloadMedia(mediaId: string): Promise<Buffer | null> {
        const token = this.accessToken;
        if (!token || token.includes('your_')) return null;

        try {
            const metaRes = await axios.get(`https://graph.facebook.com/${GRAPH_VERSION}/${mediaId}`, {
                headers: { Authorization: `Bearer ${token}` },
                timeout: 10000
            });
            const mediaUrl = metaRes.data?.url;
            if (!mediaUrl) return null;

            const fileRes = await axios.get(mediaUrl, {
                headers: { Authorization: `Bearer ${token}` },
                responseType: 'arraybuffer',
                timeout: 15000
            });
            return Buffer.from(fileRes.data);
        } catch (error: any) {
            logger.error('Failed to download WhatsApp media', error, { mediaId });
            return null;
        }
    }
}
