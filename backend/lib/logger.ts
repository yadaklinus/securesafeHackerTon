import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';

const SENSITIVE_KEYS = new Set([
    'password',
    'passwordhash',
    'adminpassword',
    'transactionpin',
    'releasepin',
    'pin',
    'bvn',
    'nin',
    'refreshtoken',
    'token',
    'authorization',
    'cookie',
    'secret',
    'cardnumber',
    'cvv'
]);

function maskObject(obj: any): any {
    if (!obj || typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) return obj.map(maskObject);

    const masked: Record<string, any> = {};
    for (const [key, val] of Object.entries(obj)) {
        if (SENSITIVE_KEYS.has(key.toLowerCase())) {
            masked[key] = '***REDACTED***';
        } else if (typeof val === 'object') {
            masked[key] = maskObject(val);
        } else {
            masked[key] = val;
        }
    }
    return masked;
}

export const correlationMiddleware = (req: Request, res: Response, next: NextFunction) => {
    const correlationId = (req.headers['x-request-id'] as string) || `req_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    (req as any).id = correlationId;
    res.setHeader('X-Request-ID', correlationId);
    next();
};

export const logger = {
    info: (message: string, meta: Record<string, any> = {}) => {
        console.log(JSON.stringify({
            level: 'INFO',
            timestamp: new Date().toISOString(),
            message,
            ...maskObject(meta)
        }));
    },
    warn: (message: string, meta: Record<string, any> = {}) => {
        console.warn(JSON.stringify({
            level: 'WARN',
            timestamp: new Date().toISOString(),
            message,
            ...maskObject(meta)
        }));
    },
    error: (message: string, err?: any, meta: Record<string, any> = {}) => {
        console.error(JSON.stringify({
            level: 'ERROR',
            timestamp: new Date().toISOString(),
            message,
            errorMessage: err?.message,
            stack: process.env.NODE_ENV !== 'production' ? err?.stack : undefined,
            ...maskObject(meta)
        }));
    }
};
