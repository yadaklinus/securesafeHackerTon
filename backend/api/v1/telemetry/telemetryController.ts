import { Request, Response } from 'express';
import prisma from '@/lib/prisma';

/**
 * Live Operations Monitor: Real-time telemetry for SecureShip admin & stage demo dashboard
 */
export async function getDashboardOverview(_req: Request, res: Response) {
    try {
        const [
            totalDeals,
            lockedDeals,
            releasedDeals,
            disputedDeals,
            totalScans,
            maliciousScans,
            scamReportsCount,
            feeRevenueAgg,
            gmvAgg
        ] = await Promise.all([
            prisma.escrowDeal.count(),
            prisma.escrowDeal.count({ where: { status: { in: ['SETTLED_LOCKED', 'DISPATCHED'] } } }),
            prisma.escrowDeal.count({ where: { status: 'RELEASED' } }),
            prisma.escrowDeal.count({ where: { status: 'DISPUTED' } }),
            prisma.forensicsScan.count(),
            prisma.forensicsScan.count({ where: { verdict: 'MALICIOUS' } }),
            prisma.scamReport.count(),
            prisma.ledgerEntry.aggregate({
                where: { type: 'PLATFORM_FEE', direction: 'CREDIT' },
                _sum: { amount: true }
            }),
            prisma.ledgerEntry.aggregate({
                where: { type: 'ESCROW_PRINCIPAL', direction: 'CREDIT' },
                _sum: { amount: true }
            })
        ]);

        const recentScans = await prisma.forensicsScan.findMany({
            take: 15,
            orderBy: { createdAt: 'desc' }
        });

        const recentDeals = await prisma.escrowDeal.findMany({
            take: 15,
            orderBy: { createdAt: 'desc' },
            select: {
                id: true,
                reference: true,
                orderTag: true,
                itemTitle: true,
                category: true,
                status: true,
                itemAmount: true,
                platformFee: true,
                totalAmount: true,
                paymentProvider: true,
                createdAt: true,
                settledAt: true,
                releasedAt: true
            }
        });

        const recentWebhooks = await prisma.webhookLog.findMany({
            take: 20,
            orderBy: { createdAt: 'desc' },
            select: {
                id: true,
                provider: true,
                eventType: true,
                reference: true,
                signatureOk: true,
                processed: true,
                createdAt: true
            }
        });

        return res.status(200).json({
            status: 'OK',
            data: {
                metrics: {
                    totalDeals,
                    lockedDeals,
                    releasedDeals,
                    disputedDeals,
                    totalScans,
                    maliciousScans,
                    scamReportsCount,
                    totalGmvNgn: Number(gmvAgg._sum.amount || 0),
                    platformFeeRevenueNgn: Number(feeRevenueAgg._sum.amount || 0)
                },
                recentScans,
                recentDeals,
                recentWebhooks
            }
        });
    } catch (error: any) {
        console.error('[Telemetry Error]:', error);
        return res.status(500).json({ status: 'ERROR', message: 'Failed to load telemetry overview.' });
    }
}

/**
 * NRS Tax & E-Invoicing Ledger Summary (Strict Fee vs. Escrow Principal Separation)
 */
export async function getTaxLedgerSummary(_req: Request, res: Response) {
    try {
        const entries = await prisma.ledgerEntry.findMany({
            where: { type: 'PLATFORM_FEE' },
            orderBy: { createdAt: 'desc' },
            take: 100
        });

        const totalFeeTurnover = entries.reduce((acc, e) => acc + Number(e.amount), 0);
        const smallCompanyThreshold = 50_000_000;

        return res.status(200).json({
            status: 'OK',
            data: {
                taxRegime: 'Nigeria Tax Act 2025 (Effective Jan 1, 2026)',
                totalEarnedFeeTurnoverNgn: totalFeeTurnover,
                smallCompanyCeilingNgn: smallCompanyThreshold,
                qualifiesForZeroCitAndVat: totalFeeTurnover <= smallCompanyThreshold,
                entries
            }
        });
    } catch {
        return res.status(500).json({ status: 'ERROR', message: 'Failed to load tax ledger.' });
    }
}
