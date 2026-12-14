import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import prisma from '@/lib/prisma';

export interface AuthenticatedUser {
    id: string;
    email: string;
    role?: string;
    tier?: string;
    isStaff: boolean;
    tokenVersion: number;
}

declare global {
    namespace Express {
        interface Request {
            user?: AuthenticatedUser;
        }
    }
}

export const authMiddleware = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return res.status(401).json({ status: "ERROR", message: "Access denied. No token provided." });
        }

        const token = authHeader.split(' ')[1];
        const secret = process.env.JWT_SECRET!;
        const decoded = jwt.verify(token, secret, { algorithms: ['HS256'] }) as any;

        const user = await prisma.user.findUnique({
            where: { id: decoded.userId },
            select: { id: true, email: true, tier: true, isSuspended: true, tokenVersion: true }
        });

        if (!user) {
            return res.status(401).json({ status: "ERROR", message: "Session invalid. User no longer exists." });
        }

        if (decoded.tokenVersion === undefined || decoded.tokenVersion !== user.tokenVersion) {
            return res.status(401).json({
                status: "ERROR",
                message: "Session invalidated. Another login session is active on this account."
            });
        }

        if (user.isSuspended) {
            return res.status(403).json({ status: "SUSPENDED", message: "Account has been suspended." });
        }

        req.user = { ...user, isStaff: false };
        next();

    } catch (error: any) {
        if (error.name === 'TokenExpiredError') {
            return res.status(401).json({ status: "ERROR", message: "Session expired. Please login again." });
        }
        if (error.name === 'JsonWebTokenError' || error.name === 'NotBeforeError') {
            return res.status(403).json({ status: "ERROR", message: "Invalid session token." });
        }
        return res.status(503).json({ status: "ERROR", message: "System busy or database unreachable." });
    }
};

export const requireRole = (allowedRoles: string[]) => {
    return (req: Request, res: Response, next: NextFunction) => {
        if (!req.user || !allowedRoles.includes(req.user.tier || req.user.role || '')) {
            return res.status(403).json({ status: "ERROR", message: "Access restricted. Insufficient permissions." });
        }
        next();
    };
};
