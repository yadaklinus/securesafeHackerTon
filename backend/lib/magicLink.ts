import crypto from 'crypto';
import prisma from '@/lib/prisma';

const LOGIN_TOKEN_TTL_MS = 10 * 60 * 1000;
export const LOGIN_LINK_TTL_MINUTES = 10;
export const LOGIN_TOKEN_PATTERN = /^[A-Za-z0-9_-]{40,64}$/;

export function normalizePhone(raw: string): string {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return '';

    const digits = trimmed.replace(/\D/g, '');
    if (digits.startsWith('0') && digits.length === 11) {
        return `234${digits.slice(1)}`;
    }
    return digits || trimmed;
}

/**
 * Returns the normalized phone plus local variants so accounts created through
 * the web form (which may store `0803...`) still match `234803...` lookups.
 */
export function phoneVariants(raw: string): string[] {
    const normalized = normalizePhone(raw);
    if (!normalized) return [];

    const variants = new Set<string>([normalized, String(raw || '').trim()]);
    if (normalized.startsWith('234') && normalized.length === 13) {
        variants.add(`0${normalized.slice(3)}`);
    }
    return Array.from(variants).filter(Boolean);
}

/**
 * Public origin for every user-facing link (login, PIN setup, vendor order
 * board). APP_BASE_URL is the API origin and must never leak into a link we
 * send to a buyer or vendor.
 */
export function webBaseUrl(): string {
    return (process.env.WEB_APP_URL || 'https://bot.codegit.tech').replace(/\/$/, '');
}

export function buildWebUrl(pathname: string): string {
    const path = pathname.startsWith('/') ? pathname : `/${pathname}`;
    return `${webBaseUrl()}${path}`;
}

export function hashLoginToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Issues a one-time login URL. The raw token is only ever placed in the URL
 * fragment, so it is never sent to the server in a request line or Referer.
 * Only its SHA-256 hash is persisted.
 */
export async function createLoginLink(params: {
    userId: string;
    phone: string;
    requestedIp?: string;
    requestedUserAgent?: string;
}): Promise<string> {
    const token = crypto.randomBytes(32).toString('base64url');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + LOGIN_TOKEN_TTL_MS);

    await prisma.$transaction([
        // Only the newest link for an account should work.
        prisma.loginToken.updateMany({
            where: { userId: params.userId, usedAt: null, expiresAt: { gt: now } },
            data: { usedAt: now }
        }),
        prisma.loginToken.create({
            data: {
                tokenHash: hashLoginToken(token),
                userId: params.userId,
                phone: params.phone,
                expiresAt,
                requestedIp: params.requestedIp?.slice(0, 100),
                requestedUserAgent: params.requestedUserAgent?.slice(0, 300)
            }
        })
    ]);

    return `${webBaseUrl()}/login#token=${encodeURIComponent(token)}`;
}

export interface LoginTokenUser {
    id: string;
    username: string;
    email: string;
    phone: string | null;
    whatsappId: string | null;
    fullName: string | null;
    tier: string;
    tokenVersion: number;
}

export interface LoginTokenResult {
    ok: boolean;
    reason?: 'invalid' | 'suspended' | 'phone_changed';
    user?: LoginTokenUser;
}

/**
 * Atomically consumes a login token and returns the owning user.
 * A token is valid only if it is unused, unexpired, and still bound to the
 * phone number that requested it.
 */
export async function consumeLoginToken(token: string): Promise<LoginTokenResult> {
    const tokenHash = hashLoginToken(token);

    return prisma.$transaction(async (tx) => {
        const record = await tx.loginToken.findUnique({
            where: { tokenHash },
            include: {
                user: {
                    select: {
                        id: true,
                        username: true,
                        email: true,
                        phone: true,
                        whatsappId: true,
                        fullName: true,
                        tier: true,
                        tokenVersion: true,
                        isSuspended: true,
                        deletedAt: true
                    }
                }
            }
        });

        if (!record || record.usedAt || record.expiresAt <= new Date()) {
            return { ok: false, reason: 'invalid' };
        }

        if (record.user.isSuspended || record.user.deletedAt) {
            return { ok: false, reason: 'suspended' };
        }

        const tokenPhone = normalizePhone(record.phone);
        const matchesPhone = [record.user.phone, record.user.whatsappId].some(
            (candidate) => Boolean(candidate) && normalizePhone(candidate as string) === tokenPhone
        );
        if (!matchesPhone) {
            return { ok: false, reason: 'phone_changed' };
        }

        const consumed = await tx.loginToken.updateMany({
            where: {
                id: record.id,
                usedAt: null,
                expiresAt: { gt: new Date() }
            },
            data: { usedAt: new Date() }
        });

        if (consumed.count !== 1) {
            return { ok: false, reason: 'invalid' };
        }

        return {
            ok: true,
            user: {
                id: record.user.id,
                username: record.user.username,
                email: record.user.email,
                phone: record.user.phone,
                whatsappId: record.user.whatsappId,
                fullName: record.user.fullName,
                tier: record.user.tier,
                tokenVersion: record.user.tokenVersion
            }
        };
    });
}
