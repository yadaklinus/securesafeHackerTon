import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { z } from 'zod';
import prisma from '@/lib/prisma';
import { EscrowProvider } from '@/services/escrowProvider';
import { WhatsAppService } from '@/services/whatsappService';
import {
    ACCESS_COOKIE,
    REFRESH_COOKIE,
    clearAuthCookies,
    getCookieToken,
    setAuthCookies
} from '@/lib/cookies';
import {
    LOGIN_LINK_TTL_MINUTES,
    LOGIN_TOKEN_PATTERN,
    consumeLoginToken,
    createLoginLink,
    normalizePhone,
    phoneVariants
} from '@/lib/magicLink';

const DUMMY_HASH = '$2b$12$invalidhashtopreventtimingattacksXXXXXXXXXXXXXXXXXX';
const ACCESS_TOKEN_EXPIRY = '2h';
const REFRESH_TOKEN_DAYS = 90;
const GRACE_PERIOD_MS = 60_000;

const RESERVED_USERNAMES = new Set([
    'admin', 'superadmin', 'secureship', 'support', 'help', 'root', 'system',
    'staff', 'moderator', 'paystack', 'monnify', 'flutterwave', 'nelfund', 'cbn'
]);

function normalizeUsername(raw: string): string {
    return raw.toLowerCase().replace(/^@/, '').replace(/[^a-z0-9_]/g, '').slice(0, 24);
}

export const registerSchema = z.object({
    username: z.string().regex(/^@?[a-zA-Z0-9_]{3,24}$/, 'Username must be 3-24 alphanumeric/underscore characters').optional(),
    email: z.string().email(),
    password: z.string().min(8, 'Password must be at least 8 characters'),
    phone: z.string().min(10).max(20).optional(),
    fullName: z.string().min(2).max(100).optional(),
    tier: z.enum(['BUYER', 'VENDOR', 'SMART_USER']).optional().default('SMART_USER')
});

export const setUsernameSchema = z.object({
    username: z.string().regex(/^@?[a-zA-Z0-9_]{3,24}$/, 'Username must be 3-24 alphanumeric/underscore characters')
});

export const changePhoneSchema = z.object({
    newPhone: z.string().min(10).max(20)
});

export const updateProfileSchema = z.object({
    fullName: z.string().trim().min(2).max(100)
});

export const loginSchema = z.object({
    email: z.string().email(),
    password: z.string().min(1)
});

export const refreshSchema = z.object({
    refreshToken: z.string().min(40).optional()
});

export const magicLinkRequestSchema = z.object({
    phone: z.string().min(10).max(20)
});

export const magicLinkConsumeSchema = z.object({
    token: z.string().regex(LOGIN_TOKEN_PATTERN, 'Invalid login link token')
});

function signAccessToken(user: { id: string; email: string; tier: string; tokenVersion: number }) {
    return jwt.sign(
        {
            userId: user.id,
            email: user.email,
            tier: user.tier,
            tokenVersion: user.tokenVersion,
            isStaff: user.tier === 'ADMIN' || user.tier === 'SUPER_ADMIN'
        },
        process.env.JWT_SECRET!,
        { algorithm: 'HS256', expiresIn: ACCESS_TOKEN_EXPIRY }
    );
}

async function issueRefreshToken(userId: string) {
    const token = crypto.randomBytes(40).toString('hex');
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000);
    await prisma.refreshToken.create({
        data: { token, userId, expiresAt }
    });
    return token;
}

export async function register(req: Request, res: Response) {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Validation failed', errors: parsed.error.issues });
    }

    const { email, password, phone, fullName, tier } = parsed.data;
    const baseUsername = normalizeUsername(parsed.data.username || fullName || email.split('@')[0]);
    const username = baseUsername.length >= 3 ? baseUsername : `user_${crypto.randomBytes(3).toString('hex')}`;

    if (RESERVED_USERNAMES.has(username)) {
        return res.status(400).json({ status: 'ERROR', message: 'This username is reserved.' });
    }

    try {
        const existing = await prisma.user.findFirst({
            where: {
                OR: [
                    { email: email.toLowerCase() },
                    { username },
                    ...(phone ? [{ phone }] : [])
                ]
            }
        });

        if (existing) {
            return res.status(409).json({ status: 'ERROR', message: 'Account with this email, username, or phone already exists.' });
        }

        const passwordHash = await bcrypt.hash(password, 12);
        const user = await prisma.user.create({
            data: {
                username,
                email: email.toLowerCase(),
                phone,
                fullName,
                passwordHash,
                tier
            }
        });

        const accessToken = signAccessToken(user);
        const refreshToken = await issueRefreshToken(user.id);
        setAuthCookies(res, accessToken, refreshToken);

        return res.status(201).json({
            status: 'OK',
            message: 'Account registered successfully.',
            data: {
                user: { id: user.id, username: user.username, email: user.email, phone: user.phone, fullName: user.fullName, tier: user.tier },
                accessToken,
                refreshToken
            }
        });
    } catch (error: any) {
        console.error('[Register Error]:', error);
        return res.status(500).json({ status: 'ERROR', message: 'Failed to register user.' });
    }
}

export async function login(req: Request, res: Response) {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Validation failed', errors: parsed.error.issues });
    }

    const { email, password } = parsed.data;

    try {
        const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });

        if (!user) {
            await bcrypt.compare(password, DUMMY_HASH);
            return res.status(401).json({ status: 'ERROR', message: 'Invalid email or password.' });
        }

        if (user.isSuspended) {
            return res.status(403).json({ status: 'SUSPENDED', message: 'Account is suspended.' });
        }

        if (user.lockoutUntil && user.lockoutUntil > new Date()) {
            return res.status(423).json({
                status: 'LOCKED',
                message: 'Too many failed attempts. Please try again later.',
                lockoutUntil: user.lockoutUntil
            });
        }

        const isValid = await bcrypt.compare(password, user.passwordHash);
        if (!isValid) {
            const nextFails = user.failedLogins + 1;
            const lockoutUntil = nextFails >= 5 ? new Date(Date.now() + 15 * 60 * 1000) : null;
            await prisma.user.update({
                where: { id: user.id },
                data: { failedLogins: nextFails, lockoutUntil }
            });
            return res.status(401).json({ status: 'ERROR', message: 'Invalid email or password.' });
        }

        // Single-session enforcement: increment tokenVersion on login
        const updatedUser = await prisma.user.update({
            where: { id: user.id },
            data: {
                failedLogins: 0,
                lockoutUntil: null,
                tokenVersion: { increment: 1 }
            }
        });

        const accessToken = signAccessToken(updatedUser);
        const refreshToken = await issueRefreshToken(updatedUser.id);
        setAuthCookies(res, accessToken, refreshToken);

        return res.status(200).json({
            status: 'OK',
            message: 'Login successful.',
            data: {
                user: { id: updatedUser.id, email: updatedUser.email, tier: updatedUser.tier, fullName: updatedUser.fullName },
                accessToken,
                refreshToken
            }
        });
    } catch (error: any) {
        console.error('[Login Error]:', error);
        return res.status(500).json({ status: 'ERROR', message: 'Login failed.' });
    }
}

export async function refresh(req: Request, res: Response) {
    const parsed = refreshSchema.safeParse(req.body || {});
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Invalid refresh token format.' });
    }

    const bodyToken = parsed.data.refreshToken;
    const cookieToken = getCookieToken(req, REFRESH_COOKIE);
    const refreshToken = bodyToken || cookieToken;
    const usingCookie = !bodyToken && Boolean(cookieToken);

    if (!refreshToken) {
        return res.status(401).json({ status: 'ERROR', message: 'Invalid or expired refresh token.' });
    }

    try {
        const stored = await prisma.refreshToken.findUnique({
            where: { token: refreshToken },
            include: { user: true }
        });

        if (!stored || stored.expiresAt < new Date()) {
            clearAuthCookies(res);
            return res.status(401).json({ status: 'ERROR', message: 'Invalid or expired refresh token.' });
        }

        if (stored.user.isSuspended || stored.user.deletedAt) {
            clearAuthCookies(res);
            return res.status(403).json({ status: 'SUSPENDED', message: 'Account is suspended.' });
        }

        if (stored.revoked) {
            const elapsed = stored.revokedAt ? Date.now() - stored.revokedAt.getTime() : Infinity;
            if (elapsed > GRACE_PERIOD_MS) {
                // Replay attack detected: revoke all tokens and bump tokenVersion
                await prisma.$transaction([
                    prisma.refreshToken.updateMany({ where: { userId: stored.userId }, data: { revoked: true, revokedAt: new Date() } }),
                    prisma.user.update({ where: { id: stored.userId }, data: { tokenVersion: { increment: 1 } } })
                ]);
                clearAuthCookies(res);
                return res.status(401).json({ status: 'ERROR', message: 'Token reuse detected. Session revoked.' });
            }
        } else {
            await prisma.refreshToken.update({
                where: { id: stored.id },
                data: { revoked: true, revokedAt: new Date() }
            });
        }

        const accessToken = signAccessToken(stored.user);
        const nextRefreshToken = await issueRefreshToken(stored.userId);

        if (usingCookie) {
            setAuthCookies(res, accessToken, nextRefreshToken);
            return res.status(200).json({ status: 'OK' });
        }

        return res.status(200).json({
            status: 'OK',
            data: { accessToken, refreshToken: nextRefreshToken }
        });
    } catch (error: any) {
        console.error('[Refresh Error]:', error);
        return res.status(500).json({ status: 'ERROR', message: 'Failed to refresh session.' });
    }
}

const pinSetupSchema = z.object({
    token: z.string().regex(/^[A-Za-z0-9_-]{40,64}$/, 'Invalid setup link token'),
    pin: z.string().regex(/^\d{4}$/, 'PIN must contain exactly 4 digits'),
    confirmPin: z.string().regex(/^\d{4}$/, 'Confirm PIN must contain exactly 4 digits')
});

export async function setupPin(req: Request, res: Response) {
    const parsed = pinSetupSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Invalid PIN submission.', errors: parsed.error.issues });
    }

    if (!crypto.timingSafeEqual(Buffer.from(parsed.data.pin), Buffer.from(parsed.data.confirmPin))) {
        return res.status(400).json({ status: 'ERROR', message: 'PIN entries do not match.' });
    }

    const pinError = EscrowProvider.validatePersonalPin(parsed.data.pin);
    if (pinError) {
        return res.status(400).json({ status: 'ERROR', message: pinError });
    }

    try {
        const personalPin = EscrowProvider.createPersonalPin(parsed.data.pin);
        const tokenHash = crypto.createHash('sha256').update(parsed.data.token).digest('hex');
        const setupCompleted = await prisma.$transaction(async (tx) => {
            const setupToken = await tx.pinSetupToken.findUnique({ where: { tokenHash } });
            if (!setupToken || setupToken.usedAt || setupToken.expiresAt <= new Date()) return false;

            const consumed = await tx.pinSetupToken.updateMany({
                where: {
                    tokenHash,
                    phone: setupToken.phone,
                    usedAt: null,
                    expiresAt: { gt: new Date() }
                },
                data: { usedAt: new Date() }
            });
            if (consumed.count !== 1) return false;

            const phone = setupToken.phone;
            const placeholderEmail = `${phone.replace(/\D/g, '')}@wa.secureship.ng`;
            let user = await tx.user.findFirst({
                where: { OR: [{ phone }, { whatsappId: phone }, { email: placeholderEmail }] }
            });

            if (!user) {
                const uniqueSuffix = crypto.randomBytes(3).toString('hex');
                user = await tx.user.create({
                    data: {
                        username: `buyer_${phone.slice(-4)}_${uniqueSuffix}`,
                        email: placeholderEmail,
                        phone,
                        whatsappId: phone,
                        passwordHash: crypto.randomBytes(32).toString('hex'),
                        tier: 'SMART_USER'
                    }
                });
            }

            await tx.user.update({
                where: { id: user.id },
                data: {
                    releasePinHash: personalPin.hash,
                    releasePinSalt: personalPin.salt
                }
            });
            return true;
        });

        if (!setupCompleted) {
            return res.status(410).json({ status: 'ERROR', message: 'This PIN setup link is expired or has already been used. Request a new link.' });
        }

        return res.status(200).json({
            status: 'OK',
            message: 'Release PIN verified and secured successfully.'
        });
    } catch (error: any) {
        console.error('[PIN Setup Error]:', error);
        return res.status(500).json({ status: 'ERROR', message: 'Could not secure the PIN.' });
    }
}

export async function logout(req: Request, res: Response) {
    const accessToken = getCookieToken(req, ACCESS_COOKIE);
    const refreshToken =
        (typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : '') ||
        getCookieToken(req, REFRESH_COOKIE);

    let userId = req.user?.id;

    try {
        if (!userId && accessToken) {
            const decoded = jwt.verify(accessToken, process.env.JWT_SECRET!, { algorithms: ['HS256'] }) as any;
            if (decoded?.userId) userId = String(decoded.userId);
        }
    } catch {
        // An expired access token can still be cleared alongside the refresh token.
    }

    try {
        if (!userId && refreshToken) {
            const stored = await prisma.refreshToken.findUnique({
                where: { token: refreshToken },
                select: { userId: true }
            });
            if (stored) userId = stored.userId;
        }

        if (userId) {
            // Log out every device: invalidate outstanding access tokens and
            // revoke all refresh tokens for the account.
            await prisma.$transaction([
                prisma.user.update({ where: { id: userId }, data: { tokenVersion: { increment: 1 } } }),
                prisma.refreshToken.updateMany({
                    where: { userId, revoked: false },
                    data: { revoked: true, revokedAt: new Date() }
                })
            ]);
        }
    } catch (error: any) {
        console.error('[Logout Error]:', error);
    }

    clearAuthCookies(res);
    return res.status(200).json({ status: 'OK', message: 'Logged out successfully.' });
}

const NEUTRAL_MAGIC_LINK_RESPONSE = {
    status: 'OK',
    message: 'If this number has a SecureShip account, a one-time login link has been sent in WhatsApp.'
};

/**
 * Web-initiated fallback: a user can ask for a login link from the web.
 * The response is always neutral so this endpoint cannot be used to discover
 * which phone numbers have SecureShip accounts.
 */
export async function requestMagicLink(req: Request, res: Response) {
    const parsed = magicLinkRequestSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Enter a valid phone number.' });
    }

    const phone = normalizePhone(parsed.data.phone);
    if (!phone) {
        return res.status(400).json({ status: 'ERROR', message: 'Enter a valid phone number.' });
    }

    try {
        const variants = phoneVariants(phone);
        const user = await prisma.user.findFirst({
            where: { OR: [{ phone: { in: variants } }, { whatsappId: { in: variants } }] },
            select: { id: true, phone: true, whatsappId: true, isSuspended: true, deletedAt: true }
        });

        if (user && !user.isSuspended && !user.deletedAt) {
            // Cooldown: tapping "resend" repeatedly should not spam WhatsApp.
            const recent = await prisma.loginToken.findFirst({
                where: { userId: user.id, createdAt: { gt: new Date(Date.now() - 60_000) } },
                select: { id: true }
            });

            if (!recent) {
                const link = await createLoginLink({
                    userId: user.id,
                    phone: user.phone || user.whatsappId || phone,
                    requestedIp: req.ip,
                    requestedUserAgent: req.headers['user-agent']
                });

                await WhatsAppService.sendInteractiveCard(
                    user.whatsappId || user.phone || phone,
                    `💻 *SecureShip Web Login*\n\n` +
                        `A one-time login link was requested for your account. Open it on the device where you want to sign in:\n${link}\n\n` +
                        `It expires in ${LOGIN_LINK_TTL_MINUTES} minutes and can only be used once. If this wasn't you, ignore this message.`
                ).catch(() => null);
            }
        }

        return res.status(200).json(NEUTRAL_MAGIC_LINK_RESPONSE);
    } catch (error: any) {
        console.error('[Magic Link Request Error]:', error);
        return res.status(200).json(NEUTRAL_MAGIC_LINK_RESPONSE);
    }
}

/**
 * Exchanges a one-time WhatsApp link for an HttpOnly cookie session.
 * The tokens themselves are never returned in the response body.
 */
export async function consumeMagicLink(req: Request, res: Response) {
    const parsed = magicLinkConsumeSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Invalid login link.' });
    }

    try {
        const result = await consumeLoginToken(parsed.data.token);
        if (!result.ok || !result.user) {
            const message =
                result.reason === 'suspended'
                    ? 'This account is suspended. Contact SecureShip support.'
                    : 'This login link is invalid, expired, or has already been used. Send "web" in WhatsApp to get a new one.';
            return res.status(410).json({ status: 'ERROR', message });
        }

        const user = result.user;
        const accessToken = signAccessToken(user);
        const refreshToken = await issueRefreshToken(user.id);
        setAuthCookies(res, accessToken, refreshToken);

        return res.status(200).json({
            status: 'OK',
            message: 'Login successful.',
            data: {
                user: {
                    id: user.id,
                    username: user.username,
                    email: user.email,
                    phone: user.phone,
                    fullName: user.fullName,
                    tier: user.tier
                }
            }
        });
    } catch (error: any) {
        console.error('[Magic Link Consume Error]:', error);
        return res.status(500).json({ status: 'ERROR', message: 'Could not complete login. Try again.' });
    }
}

export async function me(req: Request, res: Response) {
    if (!req.user?.id) {
        return res.status(401).json({ status: 'ERROR', message: 'Unauthorized.' });
    }

    const user = await prisma.user.findUnique({
        where: { id: req.user.id },
        select: {
            id: true,
            username: true,
            email: true,
            phone: true,
            whatsappId: true,
            fullName: true,
            tier: true,
            phoneRotationCount: true,
            createdAt: true,
            releasePinHash: true,
            vendorProfile: true
        }
    });

    if (!user) {
        return res.status(404).json({ status: 'ERROR', message: 'Account not found.' });
    }

    const { releasePinHash, ...safeUser } = user;
    return res.status(200).json({
        status: 'OK',
        data: { ...safeUser, hasReleasePin: Boolean(releasePinHash) }
    });
}

/**
 * Update the web profile display name.
 */
export async function updateProfile(req: Request, res: Response) {
    if (!req.user?.id) {
        return res.status(401).json({ status: 'ERROR', message: 'Unauthorized.' });
    }

    const parsed = updateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Enter a display name between 2 and 100 characters.' });
    }

    try {
        const updated = await prisma.user.update({
            where: { id: req.user.id },
            data: { fullName: parsed.data.fullName },
            select: { id: true, username: true, fullName: true }
        });

        return res.status(200).json({ status: 'OK', message: 'Profile updated.', data: updated });
    } catch {
        return res.status(500).json({ status: 'ERROR', message: 'Failed to update profile.' });
    }
}

/**
 * Claim or update unique @username (persists across phone number changes)
 */
export async function setUsername(req: Request, res: Response) {
    if (!req.user?.id) {
        return res.status(401).json({ status: 'ERROR', message: 'Unauthorized.' });
    }

    const parsed = setUsernameSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Validation failed', errors: parsed.error.issues });
    }

    const username = normalizeUsername(parsed.data.username);
    if (RESERVED_USERNAMES.has(username)) {
        return res.status(400).json({ status: 'ERROR', message: 'This username is reserved.' });
    }

    try {
        const taken = await prisma.user.findUnique({ where: { username } });
        if (taken && taken.id !== req.user.id) {
            return res.status(409).json({ status: 'ERROR', message: 'Username is already taken.' });
        }

        const updated = await prisma.user.update({
            where: { id: req.user.id },
            data: { username },
            select: { id: true, username: true }
        });

        return res.status(200).json({ status: 'OK', message: 'Username updated.', data: updated });
    } catch {
        return res.status(500).json({ status: 'ERROR', message: 'Failed to update username.' });
    }
}

/**
 * Change phone number atomically while preserving @username, deals, and trust score,
 * and recording PhoneHistory + phoneRotationCount for anti-fraud tracking.
 */
export async function changePhone(req: Request, res: Response) {
    if (!req.user?.id) {
        return res.status(401).json({ status: 'ERROR', message: 'Unauthorized.' });
    }

    const parsed = changePhoneSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Validation failed', errors: parsed.error.issues });
    }

    const newPhone = parsed.data.newPhone.trim();

    try {
        const conflict = await prisma.user.findFirst({
            where: { OR: [{ phone: newPhone }, { whatsappId: newPhone }], NOT: { id: req.user.id } }
        });
        if (conflict) {
            return res.status(409).json({ status: 'ERROR', message: 'Phone number is already linked to another account.' });
        }

        const result = await prisma.$transaction(async (tx) => {
            const current = await tx.user.findUnique({ where: { id: req.user!.id } });
            if (!current) throw new Error('User not found.');

            if (current.phone) {
                await tx.phoneHistory.create({
                    data: {
                        userId: current.id,
                        oldPhone: current.phone,
                        newPhone
                    }
                });
            }

            const updatedUser = await tx.user.update({
                where: { id: current.id },
                data: {
                    phone: newPhone,
                    whatsappId: newPhone,
                    phoneRotationCount: current.phone ? { increment: 1 } : undefined
                },
                select: { id: true, username: true, phone: true, phoneRotationCount: true }
            });

            await tx.vendorProfile.updateMany({
                where: { userId: current.id },
                data: { phone: newPhone }
            });

            return updatedUser;
        });

        return res.status(200).json({
            status: 'OK',
            message: 'Phone number updated. Your @username, escrow history, and trust score remain intact.',
            data: result
        });
    } catch (error: any) {
        return res.status(400).json({ status: 'ERROR', message: error.message || 'Failed to change phone number.' });
    }
}
