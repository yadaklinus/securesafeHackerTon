import rateLimit from 'express-rate-limit';
import { Request } from 'express';

const getClientIp = (req: Request): string => {
    return (req.headers['x-forwarded-for'] as string)?.split(',')[0].trim() ||
           req.ip ||
           req.socket.remoteAddress ||
           '127.0.0.1';
};

export const globalLimiter = rateLimit({
    windowMs: 1 * 60 * 1000,
    max: 5000,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => getClientIp(req),
    message: { status: "ERROR", message: "High traffic detected. Please slow down." }
});

export const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 15,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => getClientIp(req),
    message: { status: "ERROR", message: "Too many authentication attempts. Try again in 15 minutes." }
});

export const magicLinkLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => getClientIp(req),
    message: { status: "ERROR", message: "Too many login link requests. Try again in 15 minutes." }
});

export const refreshLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 100,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => getClientIp(req),
    message: { status: "ERROR", message: "Session refresh limit exceeded." }
});
