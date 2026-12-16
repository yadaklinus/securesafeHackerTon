import { z } from 'zod';

const envSchema = z.object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.string().transform(Number).default(3000 as any),
    DATABASE_URL: z.string().url("DATABASE_URL must be a valid PostgreSQL connection string"),
    JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters long for cryptographic safety"),
    ENCRYPTION_KEY: z.string().refine(
        (key) => Buffer.from(key).length === 32,
        "ENCRYPTION_KEY must be exactly 32 bytes (256 bits)"
    ),
    REDIS_URL: z.string().url().default('redis://localhost:6379'),
    ALLOWED_ORIGINS: z.string().min(1, "ALLOWED_ORIGINS must be comma-separated domains"),
    WEBHOOK_SECRET: z.string().optional()
});

export type EnvConfig = z.infer<typeof envSchema>;

function isRealSecret(value?: string): boolean {
    return Boolean(value && !value.includes('your_') && value.trim().length > 6);
}

export function validateEnv(): EnvConfig {
    const parsed = envSchema.safeParse(process.env);

    if (!parsed.success) {
        console.error("\n\x1b[41m\x1b[37m FATAL: ENVIRONMENT CONFIGURATION ERROR \x1b[0m");
        parsed.error.issues.forEach((issue) => {
            console.error(`\x1b[31m  ✖ [${issue.path.join('.')}] ${issue.message}\x1b[0m`);
        });
        console.error("\nProcess exiting due to invalid environment variables.\n");
        process.exit(1);
    }

    // A configured Flutterwave API key without a real webhook hash silently
    // breaks collections, payouts, and refunds. Fail fast in production instead
    // of accepting orders that can never settle.
    if (isRealSecret(process.env.FLW_SECRET_KEY) && !isRealSecret(process.env.FLW_WEBHOOK_HASH)) {
        if (parsed.data.NODE_ENV === 'production') {
            console.error("\n\x1b[41m\x1b[37m FATAL: FLW_WEBHOOK_HASH is not configured \x1b[0m");
            console.error(
                "\x1b[31m  ✖ Set FLW_WEBHOOK_HASH to the secret hash from the Flutterwave dashboard. " +
                    "Without it, every Flutterwave webhook is rejected and payments cannot settle.\x1b[0m\n"
            );
            process.exit(1);
        }
        console.warn(
            '\x1b[33m[env] FLW_WEBHOOK_HASH is missing or still a placeholder; Flutterwave webhooks will be rejected until it is set.\x1b[0m'
        );
    }

    return parsed.data;
}
