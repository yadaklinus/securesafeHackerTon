import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { z } from 'zod';
import prisma from '@/lib/prisma';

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

export const loginSchema = z.object({
    email: z.string().email(),
    password: z.string().min(1)
});

export const refreshSchema = z.object({
    refreshToken: z.string().min(40)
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
    const parsed = refreshSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Invalid refresh token format.' });
    }

    const { refreshToken } = parsed.data;

    try {
        const stored = await prisma.refreshToken.findUnique({
            where: { token: refreshToken },
            include: { user: true }
        });

        if (!stored || stored.expiresAt < new Date()) {
            return res.status(401).json({ status: 'ERROR', message: 'Invalid or expired refresh token.' });
        }

        if (stored.revoked) {
            const elapsed = stored.revokedAt ? Date.now() - stored.revokedAt.getTime() : Infinity;
            if (elapsed > GRACE_PERIOD_MS) {
                // Replay attack detected: revoke all tokens and bump tokenVersion
                await prisma.$transaction([
                    prisma.refreshToken.updateMany({ where: { userId: stored.userId }, data: { revoked: true, revokedAt: new Date() } }),
                    prisma.user.update({ where: { id: stored.userId }, data: { tokenVersion: { increment: 1 } } })
                ]);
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

        return res.status(200).json({
            status: 'OK',
            data: { accessToken, refreshToken: nextRefreshToken }
        });
    } catch (error: any) {
        console.error('[Refresh Error]:', error);
        return res.status(500).json({ status: 'ERROR', message: 'Failed to refresh session.' });
    }
}

export async function logout(req: Request, res: Response) {
    if (!req.user?.id) {
        return res.status(401).json({ status: 'ERROR', message: 'Unauthorized.' });
    }

    try {
        await prisma.$transaction([
            prisma.user.update({ where: { id: req.user.id }, data: { tokenVersion: { increment: 1 } } }),
            prisma.refreshToken.updateMany({ where: { userId: req.user.id, revoked: false }, data: { revoked: true, revokedAt: new Date() } })
        ]);
        return res.status(200).json({ status: 'OK', message: 'Logged out successfully.' });
    } catch {
        return res.status(500).json({ status: 'ERROR', message: 'Logout failed.' });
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
            fullName: true,
            tier: true,
            phoneRotationCount: true,
            createdAt: true,
            vendorProfile: true
        }
    });

    return res.status(200).json({ status: 'OK', data: user });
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
