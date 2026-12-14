import { Request, Response } from 'express';
import { z } from 'zod';
import prisma from '@/lib/prisma';
import { generateRef } from '@/lib/crypto';
import { normalizePhone } from '@/lib/magicLink';
import { ForensicsProvider } from '@/services/forensicsProvider';

/**
 * Match the WhatsApp bot's canonical indicator format so a number reported in
 * the bot (`234803...`) is also found when checked from the web (`0803...`).
 */
function canonicalIndicator(indicatorType: string, value: string): string {
    if (indicatorType === 'PHONE') return normalizePhone(value);
    if (indicatorType === 'SOCIAL_HANDLE') return value.trim().replace(/^@/, '');
    return value.trim().toLowerCase();
}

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
    reason: z.string().min(5).max(500),
    reportedName: z.string().trim().min(1).max(120).optional()
});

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
        const value = canonicalIndicator(parsed.data.indicatorType, parsed.data.value);
        const result = await ForensicsProvider.checkCrowdLedger(parsed.data.indicatorType, value);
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

    const { indicatorType, reason, reportedName } = parsed.data;
    const value = canonicalIndicator(indicatorType, parsed.data.value);
    try {
        // Use the same anti-spam ledger as the WhatsApp bot so one account cannot
        // flood the ledger, then enrich the record with the optional alias.
        const reporterPhone =
            req.user?.phone || req.user?.whatsappId || `web:${req.user?.id || 'anon'}`;
        const { report } = await ForensicsProvider.submitAntiSpamReport(
            indicatorType,
            value,
            reporterPhone,
            reason
        );

        const saved = reportedName
            ? await prisma.scamReport.update({
                  where: { id: report.id },
                  data: { reportedName }
              })
            : report;

        return res.status(201).json({
            status: 'OK',
            message: 'Scammer indicator recorded in Crowd Scammer Ledger.',
            data: saved
        });
    } catch (error: any) {
        const message = String(error?.message || '');
        if (message.includes('already reported')) {
            return res.status(429).json({ status: 'ERROR', message });
        }
        if (message.includes('suspended')) {
            return res.status(403).json({ status: 'ERROR', message });
        }
        return res.status(500).json({ status: 'ERROR', message: 'Failed to submit scam report.' });
    }
}

export async function listRecentReports(req: Request, res: Response) {
    const limit = Math.min(Math.max(Number(req.query.limit) || 10, 1), 25);
    try {
        const reports = await prisma.scamReport.findMany({
            take: limit,
            orderBy: [{ isConfirmed: 'desc' }, { createdAt: 'desc' }],
            select: {
                id: true,
                indicatorType: true,
                maskedValue: true,
                reportedName: true,
                reason: true,
                reportCount: true,
                verifiedCount: true,
                unverifiedCount: true,
                isConfirmed: true,
                createdAt: true
            }
        });
        return res.status(200).json({ status: 'OK', data: reports });
    } catch {
        return res.status(500).json({ status: 'ERROR', message: 'Failed to load recent scam reports.' });
    }
}
