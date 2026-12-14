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

    return parsed.data;
}
