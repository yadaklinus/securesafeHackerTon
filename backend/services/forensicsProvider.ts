import axios from 'axios';
import { deterministicHash } from '@/lib/crypto';
import prisma from '@/lib/prisma';

const PROTECTED_DOMAINS = [
    'nelfund.gov.ng',
    'jamb.gov.ng',
    'nysc.gov.ng',
    'tetfund.gov.ng',
    'opayweb.com',
    'moniepoint.com',
    'palmpay.com',
    'gtbank.com',
    'accessbankplc.com',
    'zenithbank.com',
    'ubagroup.com',
    'firstbanknigeria.com',
    'kuda.com',
    'paystack.com',
    'flutterwave.com'
];

const SHORTENER_HOSTS = new Set([
    'bit.ly', 'tinyurl.com', 't.co', 'cutt.ly', 'rb.gy', 'shorturl.at', 'is.gd', 'ow.ly'
]);

const SUSPICIOUS_TLDS = ['.xyz', '.top', '.club', '.buzz', '.icu', '.tk', '.ml', '.ga', '.cf', '.click', '.shop'];

const EDITING_SOFTWARE_MARKERS = [
    'photoshop', 'canva', 'picsart', 'pixellab', 'snapseed', 'gimp', 'lightroom', 'coreldraw', 'illustrator', 'capcut'
];

export interface ScanResult {
    verdict: 'SAFE' | 'SUSPICIOUS' | 'MALICIOUS';
    riskScore: number;
    reasons: string[];
    details: Record<string, any>;
}

function levenshtein(a: string, b: string): number {
    const dp: number[][] = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
    for (let i = 0; i <= a.length; i++) dp[i][0] = i;
    for (let j = 0; j <= b.length; j++) dp[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
        }
    }
    return dp[a.length][b.length];
}

export class ForensicsProvider {
    /**
     * Scan a URL for typosquatting, young RDAP registration (<30 days), URL shorteners, or crowd-reported domains
     */
    static async scanUrl(rawUrl: string): Promise<ScanResult> {
        const reasons: string[] = [];
        let riskScore = 0;
        let host = '';

        try {
            const normalized = rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`;
            const parsed = new URL(normalized);
            host = parsed.hostname.toLowerCase().replace(/^www\./, '');
            if (parsed.protocol === 'http:') {
                riskScore += 15;
                reasons.push('Unencrypted HTTP link (no TLS/HTTPS)');
            }
        } catch {
            return {
                verdict: 'SUSPICIOUS',
                riskScore: 55,
                reasons: ['Malformed URL structure'],
                details: { rawUrl }
            };
        }

        // 1. Check crowd scammer ledger
        const domainHash = deterministicHash(`DOMAIN:${host}`);
        if (domainHash) {
            const reported = await prisma.scamReport.findUnique({ where: { indicatorHash: domainHash } });
            if (reported) {
                riskScore += 80;
                reasons.push(`Domain flagged ${reported.reportCount}x in SecureShip Crowd Scammer Ledger`);
            }
        }

        // 2. Check URL shorteners
        if (SHORTENER_HOSTS.has(host)) {
            riskScore += 35;
            reasons.push('Uses a masked URL shortener hiding final destination');
        }

        // 3. Check suspicious TLDs
        if (SUSPICIOUS_TLDS.some(tld => host.endsWith(tld))) {
            riskScore += 25;
            reasons.push('Uses high-risk disposable TLD');
        }

        // 4. Typosquatting / Levenshtein distance against Nigerian banks & gov portals
        let closestMatch: { domain: string; distance: number } | null = null;
        for (const official of PROTECTED_DOMAINS) {
            if (host === official || host.endsWith(`.${official}`)) {
                closestMatch = { domain: official, distance: 0 };
                break;
            }
            const dist = levenshtein(host, official);
            if (dist > 0 && dist <= 3) {
                closestMatch = { domain: official, distance: dist };
                riskScore += 65;
                reasons.push(`Possible typosquatting impersonating official domain '${official}'`);
                break;
            }
            const brand = official.split('.')[0];
            if (host.includes(brand) && !host.endsWith(official)) {
                riskScore += 55;
                reasons.push(`Contains protected brand '${brand}' on unofficial domain '${host}'`);
                break;
            }
        }

        // 5. RDAP Domain Age Lookup (< 30 days = major phishing signal)
        let domainAgeDays: number | null = null;
        try {
            const rdap = await axios.get(`https://rdap.org/domain/${encodeURIComponent(host)}`, { timeout: 2500 });
            const regEvent = (rdap.data?.events || []).find((e: any) => e.eventAction === 'registration');
            if (regEvent?.eventDate) {
                const created = new Date(regEvent.eventDate);
                domainAgeDays = Math.floor((Date.now() - created.getTime()) / (1000 * 60 * 60 * 24));
                if (domainAgeDays < 30) {
                    riskScore += 50;
                    reasons.push(`Newly registered domain (${domainAgeDays} days old)`);
                }
            }
        } catch {
            // RDAP lookup optional if registry doesn't support RDAP
        }

        riskScore = Math.min(100, riskScore);
        const verdict: ScanResult['verdict'] =
            riskScore >= 60 ? 'MALICIOUS' : riskScore >= 30 ? 'SUSPICIOUS' : 'SAFE';

        return {
            verdict,
            riskScore,
            reasons: reasons.length ? reasons : ['No phishing or impersonation indicators detected'],
            details: { host, domainAgeDays, closestMatch }
        };
    }

    /**
     * Inspect forwarded bank receipt image bytes for editing software signatures (Canva/PixelLab/Photoshop) & metadata anomalies
     */
    static scanReceiptBuffer(buffer: Buffer, filename = 'receipt.jpg'): ScanResult {
        const reasons: string[] = [];
        let riskScore = 0;
        const ascii = buffer.toString('latin1').toLowerCase();

        const detectedEditors = EDITING_SOFTWARE_MARKERS.filter(m => ascii.includes(m));
        if (detectedEditors.length > 0) {
            riskScore += 75;
            reasons.push(`Image metadata contains editing software signature: ${detectedEditors.join(', ')}`);
        }

        const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
        const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
        if (!isJpeg && !isPng) {
            riskScore += 40;
            reasons.push('Unusual image header for a mobile banking receipt screenshot');
        }

        if (isJpeg && !ascii.includes('exif') && buffer.length < 25_000) {
            riskScore += 25;
            reasons.push('Stripped metadata and low-entropy re-saved JPEG');
        }

        riskScore = Math.min(100, riskScore);
        const verdict: ScanResult['verdict'] =
            riskScore >= 60 ? 'MALICIOUS' : riskScore >= 30 ? 'SUSPICIOUS' : 'SAFE';

        return {
            verdict,
            riskScore,
            reasons: reasons.length ? reasons : ['No receipt tampering signatures detected (still verify settlement via Escrow!)'],
            details: { filename, sizeBytes: buffer.length, detectedEditors, isJpeg, isPng }
        };
    }

    /**
     * Magic-byte validator to catch disguised .apk / executable malware (e.g. Bursary_Form.apk)
     */
    static scanFileMagicBytes(buffer: Buffer, filename: string): ScanResult {
        const reasons: string[] = [];
        let riskScore = 0;
        const lowerName = filename.toLowerCase();

        const isZipOrApk = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
        const isPeExe = buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a;
        const isElf = buffer.length >= 4 && buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46;

        if (lowerName.endsWith('.apk') || (isZipOrApk && buffer.toString('latin1').includes('AndroidManifest.xml'))) {
            riskScore = 95;
            reasons.push('Executable Android APK payload detected (high malware risk)');
        } else if (isPeExe || isElf) {
            riskScore = 95;
            reasons.push('Executable binary payload detected');
        }

        const verdict: ScanResult['verdict'] =
            riskScore >= 60 ? 'MALICIOUS' : riskScore >= 30 ? 'SUSPICIOUS' : 'SAFE';

        return {
            verdict,
            riskScore,
            reasons: reasons.length ? reasons : ['File magic bytes appear safe'],
            details: { filename, sizeBytes: buffer.length }
        };
    }

    /**
     * Crowd Scammer Ledger lookup by phone, bank account, social handle, or domain
     */
    static async checkCrowdLedger(indicatorType: 'PHONE' | 'BANK_ACCOUNT' | 'DOMAIN' | 'SOCIAL_HANDLE', rawValue: string) {
        const normalized = rawValue.trim().toLowerCase();
        const hash = deterministicHash(`${indicatorType}:${normalized}`);
        if (!hash) return { flagged: false, verifiedFlagged: false, report: null };

        const report = await prisma.scamReport.findUnique({ where: { indicatorHash: hash } });
        return {
            flagged: Boolean(report && report.verifiedCount > 0),
            hasUnverifiedWarnings: Boolean(report && report.unverifiedCount > 0),
            report
        };
    }

    /**
     * Anti-Spam Scammer Reporting:
     * - 1 phone = max 1 unverified report per target per 30 days
     * - Unverified reports NEVER ban a seller or reduce their score
     * - Verified reports (from paid EscrowDeal disputes with proof) ban a seller after 3 verified disputes
     */
    static async submitAntiSpamReport(
        indicatorType: 'PHONE' | 'BANK_ACCOUNT' | 'DOMAIN' | 'SOCIAL_HANDLE',
        rawValue: string,
        reporterPhone: string,
        reason: string,
        verifiedDealId?: string
    ) {
        const normalized = rawValue.trim().toLowerCase();
        const indicatorHash = deterministicHash(`${indicatorType}:${normalized}`);
        const reporterPhoneHash = deterministicHash(`REPORTER:${reporterPhone.trim()}`);
        if (!indicatorHash || !reporterPhoneHash) {
            throw new Error('Invalid report target or reporter.');
        }

        // Check if reporter is banned from reporting due to false disputes
        const reporterUser = await prisma.user.findFirst({ where: { phone: reporterPhone } });
        if (reporterUser && !reporterUser.canReport) {
            throw new Error('Your reporting privileges were suspended due to repeated false disputes.');
        }

        const isVerified = Boolean(verifiedDealId);
        const maskedValue =
            normalized.length <= 5 ? '***' : `${normalized.slice(0, 4)}***${normalized.slice(-3)}`;

        const existingReport = await prisma.scamReport.findUnique({ where: { indicatorHash } });

        if (existingReport && !isVerified) {
            const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
            const recentVote = await prisma.reportVote.findFirst({
                where: {
                    scamReportId: existingReport.id,
                    reporterPhoneHash,
                    createdAt: { gt: thirtyDaysAgo }
                }
            });
            if (recentVote) {
                throw new Error('You already reported this target within the last 30 days (anti-spam limit).');
            }
        }

        const report = await prisma.$transaction(async (tx) => {
            const upserted = await tx.scamReport.upsert({
                where: { indicatorHash },
                create: {
                    indicatorType,
                    indicatorHash,
                    maskedValue,
                    reason,
                    reportCount: 1,
                    unverifiedCount: isVerified ? 0 : 1,
                    verifiedCount: isVerified ? 1 : 0,
                    isConfirmed: isVerified,
                    reporterId: reporterUser?.id
                },
                update: {
                    reportCount: { increment: 1 },
                    ...(isVerified ? { verifiedCount: { increment: 1 }, isConfirmed: true } : { unverifiedCount: { increment: 1 } }),
                    reason
                }
            });

            await tx.reportVote.create({
                data: {
                    scamReportId: upserted.id,
                    reporterPhoneHash,
                    dealId: verifiedDealId,
                    isVerified,
                    reason
                }
            });

            // Auto-ban seller only after 3 VERIFIED disputes (never from unverified spam)
            if (isVerified && indicatorType === 'PHONE' && upserted.verifiedCount >= 3) {
                await tx.vendorProfile.updateMany({
                    where: { phone: normalized },
                    data: { isBanned: true }
                });
            }

            return upserted;
        });

        return { report, isVerified };
    }
}
