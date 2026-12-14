import 'dotenv/config';

import { validateEnv } from '@/lib/validateEnv';

// Validate environment variables before listening
const env = validateEnv();

import app from '@/app';
import prisma from '@/lib/prisma';
import { startWhatsAppWorker } from '@/services/whatsappQueue';
import { startWhatsAppWebClient } from '@/services/whatsappWebClient';
import { startEscrowExpiryJob } from '@/jobs/escrowExpiryJob';
import { startCleanupJob } from '@/jobs/cleanupJob';

async function main() {
    try {
        await prisma.$connect();
        console.log('\x1b[32m✔ PostgreSQL Database connected successfully.\x1b[0m');

        // Start background workers and cron jobs
        if (process.env.ENABLE_WORKERS !== 'false') {
            await startWhatsAppWorker();
            startEscrowExpiryJob();
            startCleanupJob();
            console.log('\x1b[32m✔ Background Workers & Cron Jobs initialized.\x1b[0m');
        }

        // Start whatsapp-web.js client when enabled
        if (process.env.ENABLE_WHATSAPP_WEB === 'true') {
            startWhatsAppWebClient();
        }

        const PORT = env.PORT || 3980;
        app.listen(PORT, () => {
            console.log(`\x1b[32m✔ Server listening on http://localhost:${PORT}\x1b[0m`);
            console.log(`\x1b[36m✔ Environment: ${env.NODE_ENV}\x1b[0m\n`);
        });
    } catch (error) {
        console.error('\x1b[31m✖ Startup failure:\x1b[0m', error);
        process.exit(1);
    }
}

main();
