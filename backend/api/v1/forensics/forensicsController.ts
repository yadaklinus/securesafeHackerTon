import { Request, Response } from 'express';
import { z } from 'zod';
import prisma from '@/lib/prisma';
import { deterministicHash, generateRef } from '@/lib/crypto';
import { ForensicsProvider } from '@/services/forensicsProvider';

export const scanUrlSchema = z.object({
    url: z.string().min(4).max(2048),
    whatsappFrom: z.string().optional()
});

export const scanReceiptSchema = z.object({
    base64Image: z.string().min(20),
    filename: z.string().optional().default('receipt.jpg'),
    whatsappFrom: z.string().optional()
});

export const scanFileSchema = z.object({
    base64File: z.string().min(8),
    filename: z.string().min(1),
    whatsappFrom: z.string().optional()
});

export const checkIndicatorSchema = z.object({
    indicatorType: z.enum(['PHONE', 'BANK_ACCOUNT', 'DOMAIN', 'SOCIAL_HANDLE']),
    value: z.string().min(3).max(255)
});

export const reportScammerSchema = z.object({
    indicatorType: z.enum(['PHONE', 'BANK_ACCOUNT', 'DOMAIN', 'SOCIAL_HANDLE']),
    value: z.string().min(3).max(255),
    reason: z.string().min(5).max(500)
});

function maskIndicator(value: string): string {
    const trimmed = value.trim();
    if (trimmed.length <= 5) return '***';
    return `${trimmed.slice(0, 4)}***${trimmed.slice(-3)}`;
}

export async function scanUrl(req: Request, res: Response) {
    const parsed = scanUrlSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Validation failed', errors: parsed.error.issues });
    }

    const start = Date.now();
    try {
        const result = await ForensicsProvider.scanUrl(parsed.data.url);
        const latencyMs = Date.now() - start;

        const scan = await prisma.forensicsScan.create({
            data: {
                reference: generateRef('SCN'),
                userId: req.user?.id,
                whatsappFrom: parsed.data.whatsappFrom,
                scanType: 'URL_PHISHING',
                target: parsed.data.url,
                verdict: result.verdict,
                riskScore: result.riskScore,
                findings: { reasons: result.reasons, ...result.details },
                latencyMs
            }
        });

        return res.status(200).json({ status: 'OK', data: { scan, ...result } });
    } catch (error: any) {
        console.error('[Scan URL Error]:', error);
        return res.status(500).json({ status: 'ERROR', message: 'Failed to scan URL.' });
    }
}

export async function scanReceipt(req: Request, res: Response) {
    const parsed = scanReceiptSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Validation failed', errors: parsed.error.issues });
    }

    const start = Date.now();
    try {
        const cleanB64 = parsed.data.base64Image.replace(/^data:image\/\w+;base64,/, '');
        const buffer = Buffer.from(cleanB64, 'base64');
        const result = ForensicsProvider.scanReceiptBuffer(buffer, parsed.data.filename);
        const latencyMs = Date.now() - start;

        const scan = await prisma.forensicsScan.create({
            data: {
                reference: generateRef('RCP'),
                userId: req.user?.id,
                whatsappFrom: parsed.data.whatsappFrom,
                scanType: 'RECEIPT_TAMPER',
                target: parsed.data.filename,
                verdict: result.verdict,
                riskScore: result.riskScore,
                findings: { reasons: result.reasons, ...result.details },
                latencyMs
            }
        });

        return res.status(200).json({ status: 'OK', data: { scan, ...result } });
    } catch {
        return res.status(500).json({ status: 'ERROR', message: 'Failed to analyze receipt image.' });
    }
}

export async function scanFile(req: Request, res: Response) {
    const parsed = scanFileSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Validation failed', errors: parsed.error.issues });
    }

    const start = Date.now();
    try {
        const buffer = Buffer.from(parsed.data.base64File, 'base64');
        const result = ForensicsProvider.scanFileMagicBytes(buffer, parsed.data.filename);
        const latencyMs = Date.now() - start;

        const scan = await prisma.forensicsScan.create({
            data: {
                reference: generateRef('FIL'),
                userId: req.user?.id,
                whatsappFrom: parsed.data.whatsappFrom,
                scanType: 'FILE_PAYLOAD',
                target: parsed.data.filename,
                verdict: result.verdict,
                riskScore: result.riskScore,
                findings: { reasons: result.reasons, ...result.details },
                latencyMs
            }
        });

        return res.status(200).json({ status: 'OK', data: { scan, ...result } });
    } catch {
        return res.status(500).json({ status: 'ERROR', message: 'Failed to scan file.' });
    }
}

export async function checkIndicator(req: Request, res: Response) {
    const parsed = checkIndicatorSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Validation failed', errors: parsed.error.issues });
    }

    try {
        const result = await ForensicsProvider.checkCrowdLedger(parsed.data.indicatorType, parsed.data.value);
        return res.status(200).json({ status: 'OK', data: result });
    } catch {
        return res.status(500).json({ status: 'ERROR', message: 'Failed to check scammer ledger.' });
    }
}

export async function reportScammer(req: Request, res: Response) {
    const parsed = reportScammerSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ status: 'ERROR', message: 'Validation failed', errors: parsed.error.issues });
    }

    const { indicatorType, value, reason } = parsed.data;
    const hash = deterministicHash(`${indicatorType}:${value.trim().toLowerCase()}`);
    if (!hash) {
        return res.status(400).json({ status: 'ERROR', message: 'Invalid indicator value.' });
    }

    try {
        const report = await prisma.scamReport.upsert({
            where: { indicatorHash: hash },
            create: {
                indicatorType,
                indicatorHash: hash,
                maskedValue: maskIndicator(value),
                reason,
                reportCount: 1,
                reporterId: req.user?.id
            },
            update: {
                reportCount: { increment: 1 },
                reason
            }
        });

        return res.status(201).json({
            status: 'OK',
            message: 'Scammer indicator recorded in Crowd Scammer Ledger.',
            data: report
        });
    } catch {
        return res.status(500).json({ status: 'ERROR', message: 'Failed to submit scam report.' });
    }
}
