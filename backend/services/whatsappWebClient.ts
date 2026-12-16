// @ts-ignore — qrcode-terminal has no bundled types
import qrcode from 'qrcode-terminal';
import fs from 'fs';
import { Client, LocalAuth } from 'whatsapp-web.js';
import { logger } from '@/lib/logger';
import { setWhatsAppWebClient } from '@/services/whatsappService';
import { enqueueWhatsAppEvent } from '@/services/whatsappQueue';

function stripJid(jid: string): string {
    return String(jid || '').replace(/@(c\.us|s\.whatsapp\.net|lid)$/i, '');
}

function resolveBrowserExecutable(): string | undefined {
    if (process.env.PUPPETEER_EXECUTABLE_PATH) return process.env.PUPPETEER_EXECUTABLE_PATH;
    const candidates = [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
    ];
    return candidates.find((p) => fs.existsSync(p));
}

export function startWhatsAppWebClient(): Client {
    const executablePath = resolveBrowserExecutable();
    const client = new Client({
        authStrategy: new LocalAuth({
            dataPath: './.wwebjs_auth'
        }),
        puppeteer: {
            ...(executablePath ? { executablePath } : {}),
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--disable-accelerated-2d-canvas',
                '--no-first-run',
                '--no-zygote',
                '--disable-gpu'
            ]
        }
    });

    setWhatsAppWebClient(client);

    client.on('qr', (qr: string) => {
        console.log('\n--- SCAN QR CODE TO CONNECT SECURESHIP WHATSAPP ---');
        qrcode.generate(qr, { small: true });
    });

    client.on('ready', () => {
        console.log('\x1b[32m✔ SecureShip whatsapp-web.js Client is READY!\x1b[0m');
    });

    client.on('auth_failure', (msg: string) => {
        logger.error('whatsapp-web.js authentication failure', new Error(msg));
    });

    client.on('message', async (message: any) => {
        try {
            if (message.isStatus || message.from === 'status@broadcast' || message.from.endsWith('@g.us')) {
                return;
            }

            const rawJid = String(message.from || '');
            const waId = stripJid(rawJid);
            let from = waId;

            // Resolve real phone number when WhatsApp sends an @lid JID
            if (rawJid.endsWith('@lid')) {
                try {
                    const contact = await message.getContact();
                    if (contact?.number) {
                        from = contact.number;
                    }
                } catch {
                    // keep stripped lid if contact lookup fails
                }
            }

            let contextId: string | undefined;

            if (message.hasQuotedMsg) {
                try {
                    const quoted = await message.getQuotedMessage();
                    contextId = quoted?.id?._serialized;
                } catch {
                    // ignore quoted fetch error
                }
            }

            let mediaPayload: { type: 'image' | 'document'; base64: string; filename: string } | undefined;
            if (message.hasMedia) {
                try {
                    const media = await message.downloadMedia();
                    if (media?.data) {
                        const isImage = (media.mimetype || '').startsWith('image/');
                        mediaPayload = {
                            type: isImage ? 'image' : 'document',
                            base64: media.data,
                            filename: media.filename || (isImage ? 'receipt.jpg' : 'attachment.bin')
                        };
                    }
                } catch (err: any) {
                    logger.warn('Failed to download whatsapp-web.js media', { error: err.message });
                }
            }

            // Normalize into the unified SecureShip event payload
            await enqueueWhatsAppEvent({
                entry: [
                    {
                        changes: [
                            {
                                value: {
                                    messages: [
                                        {
                                            id: message.id?._serialized || message.id,
                                            from,
                                            waId,
                                            replyJid: rawJid,
                                            type: mediaPayload ? mediaPayload.type : 'text',
                                            text: { body: message.body || '' },
                                            context: contextId ? { id: contextId } : undefined,
                                            wwebMedia: mediaPayload
                                        }
                                    ]
                                }
                            }
                        ]
                    }
                ]
            });
        } catch (error: any) {
            logger.error('whatsapp-web.js inbound handler error', error);
        }
    });

    console.log('Initializing SecureShip whatsapp-web.js Client...');
    void client.initialize().catch((error: unknown) => {
        const startupError = error instanceof Error ? error : new Error(String(error));
        logger.error('Failed to initialize whatsapp-web.js client', startupError);
    });
    return client;
}
