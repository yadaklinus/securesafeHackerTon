import { Pool, PoolConfig } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

const connectionString = process.env.DATABASE_URL;
const isProduction = process.env.NODE_ENV === 'production';

/**
 * Resolve the Postgres schema for the Prisma adapter.
 *
 * PrismaPg qualifies generated queries with the adapter schema (default
 * "public") and ignores any search_path supplied through the connection
 * options. Reading the schema from DATABASE_SCHEMA or the conventional
 * `?schema=` URL parameter keeps isolated databases (such as the payment smoke
 * tests) from ever touching "public".
 */
function resolveDatabaseSchema(url?: string): string | undefined {
    const explicit = process.env.DATABASE_SCHEMA?.trim();
    if (explicit) return explicit;
    if (!url) return undefined;
    try {
        return new URL(url).searchParams.get('schema')?.trim() || undefined;
    } catch {
        return undefined;
    }
}

const rawSchema = resolveDatabaseSchema(connectionString);
const databaseSchema =
    rawSchema && /^[A-Za-z_][A-Za-z0-9_]*$/.test(rawSchema) ? rawSchema : undefined;

const poolConfig: PoolConfig = {
    connectionString,
    max: 20,
    min: 2,
    maxUses: 1000,
    connectionTimeoutMillis: 30000,
    idleTimeoutMillis: 10000,
    allowExitOnIdle: true,
};

// Raw SQL ($queryRaw) is not rewritten by the adapter, so make sure the
// connection's search_path matches the schema used for generated queries.
if (databaseSchema) {
    let existingOptions = '';
    try {
        existingOptions = new URL(connectionString || '').searchParams.get('options') || '';
    } catch {
        existingOptions = '';
    }
    poolConfig.options = existingOptions.includes('search_path')
        ? existingOptions
        : [existingOptions, `-c search_path=${databaseSchema}`].filter(Boolean).join(' ');
}

const pool = new Pool(poolConfig);

const adapter = new PrismaPg(pool, databaseSchema ? { schema: databaseSchema } : undefined);

const prismaClientSingleton = () => {
    return new PrismaClient({
        adapter,
        log: isProduction ? ['error', 'warn'] : ['query', 'error', 'warn'],
    });
};

const globalForPrisma = global as unknown as { prisma: PrismaClient };
export const prisma = globalForPrisma.prisma || prismaClientSingleton();

if (!isProduction) globalForPrisma.prisma = prisma;
export default prisma;
