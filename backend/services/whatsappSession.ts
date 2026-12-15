import { redisClient, ensureRedisConnected } from '@/lib/redis';
import { logger } from '@/lib/logger';
import { PaymentProvider, PaymentGatewayName } from '@/services/paymentProvider';

export interface BotSession {
    step:
        | 'IDLE'
        | 'SCAM_CHECK_WAIT'
        | 'BUY_ITEM'
        | 'BUY_SELLER'
        | 'BUY_AMOUNT'
        | 'ONBOARD_NAME'
        | 'ONBOARD_USERNAME'
        | 'ONBOARD_BANK'
        | 'CREATE_PRODUCT_ITEM'
        | 'CREATE_PRODUCT_PRICE'
        | 'MENU_LIST';
    data: Record<string, any>;
    updatedAt: number;
}

const memorySessions = new Map<string, BotSession>();
const SESSION_TTL_SEC = 1800; // 30 minutes
const REDIS_OP_TIMEOUT_MS = 1500;

const NIGERIAN_BANKS: Array<{
    name: string;
    aliases: string[];
    codes: Partial<Record<PaymentGatewayName, string>> & { FLUTTERWAVE: string; PAYSTACK: string };
}> = [
    {
        name: 'GTBank',
        aliases: ['gtb', 'gtbank', 'gt bank', 'guaranty', 'guaranty trust', 'guaranty trust bank', '058'],
        codes: { FLUTTERWAVE: '058', PAYSTACK: '058' }
    },
    {
        name: 'OPay',
        aliases: ['opay', 'o pay', '999992', '100004'],
        codes: { FLUTTERWAVE: '100004', PAYSTACK: '999992' }
    },
    {
        name: 'PalmPay',
        aliases: ['palmpay', 'palm pay', '999991', '100033'],
        codes: { FLUTTERWAVE: '100033', PAYSTACK: '999991' }
    },
    {
        name: 'Moniepoint',
        aliases: ['moniepoint', 'monie point', 'moniepoint mfb', 'moniepoint microfinance bank', '50515', '090405'],
        codes: { FLUTTERWAVE: '090405', PAYSTACK: '50515' }
    },
    {
        name: 'Kuda',
        aliases: ['kuda', 'kuda bank', 'kudabank', '50211', '090267'],
        codes: { FLUTTERWAVE: '090267', PAYSTACK: '50211' }
    },
    {
        name: 'Access Bank',
        aliases: ['access', 'access bank', 'access bank diamond', 'diamond', '044'],
        codes: { FLUTTERWAVE: '044', PAYSTACK: '044' }
    },
    {
        name: 'UBA',
        aliases: ['uba', 'united bank', 'united bank for africa', 'united bank of africa', '033'],
        codes: { FLUTTERWAVE: '033', PAYSTACK: '033' }
    },
    {
        name: 'Zenith Bank',
        aliases: ['zenith', 'zenith bank', 'zenith bank plc', '057'],
        codes: { FLUTTERWAVE: '057', PAYSTACK: '057' }
    },
    {
        name: 'First Bank',
        aliases: ['first bank', 'firstbank', 'first bank of nigeria', 'first bank plc', 'fbn', '011'],
        codes: { FLUTTERWAVE: '011', PAYSTACK: '011' }
    },
    {
        name: 'Fidelity Bank',
        aliases: ['fidelity', 'fidelity bank', '070'],
        codes: { FLUTTERWAVE: '070', PAYSTACK: '070' }
    },
    {
        name: 'Wema Bank',
        aliases: ['wema', 'wema bank', 'wema bank plc', 'alat', 'alat by wema', '035'],
        codes: { FLUTTERWAVE: '035', PAYSTACK: '035' }
    },
    {
        name: 'Stanbic IBTC',
        aliases: ['stanbic', 'stanbic ibtc', 'stanbic ibtc bank', '221'],
        codes: { FLUTTERWAVE: '221', PAYSTACK: '221' }
    },
    {
        name: 'Sterling Bank',
        aliases: ['sterling', 'sterling bank', 'sterling bank plc', '232'],
        codes: { FLUTTERWAVE: '232', PAYSTACK: '232' }
    },
    {
        name: 'Union Bank',
        aliases: ['union', 'union bank', 'union bank of nigeria', 'union bank plc', '032'],
        codes: { FLUTTERWAVE: '032', PAYSTACK: '032' }
    },
    {
        name: 'Ecobank',
        aliases: ['eco', 'ecobank', 'ecobank nigeria', 'ecobank plc', '050'],
        codes: { FLUTTERWAVE: '050', PAYSTACK: '050' }
    },
    {
        name: 'FCMB',
        aliases: ['fcmb', 'first city monument', 'first city monument bank', '214'],
        codes: { FLUTTERWAVE: '214', PAYSTACK: '214' }
    },
    {
        name: 'Unity Bank',
        aliases: ['unity', 'unity bank', 'unity bank plc', '215'],
        codes: { FLUTTERWAVE: '215', PAYSTACK: '215' }
    }
];

const GENERIC_BANK_WORDS = new Set([
    'bank', 'plc', 'limited', 'ltd', 'microfinance', 'mfb', 'nigeria', 'the', 'of', 'and', 'for', 'by', 'digital', 'services'
]);

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => {
        if (timer) clearTimeout(timer);
    });
}

function normalizeBankText(value: string): string {
    return String(value || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function containsPhrase(haystack: string, needle: string): boolean {
    if (!needle || needle.length < 2) return false;
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|\\s)${escaped}($|\\s)`).test(haystack);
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

function findLiveBankForKnownBank(
    liveBanks: Array<{ code: string; name: string }>,
    knownBank: (typeof NIGERIAN_BANKS)[number],
    normalizedInput: string,
    mentionsSpecialVariant: boolean
): { code: string; name: string } | null {
    let best: { bank: { code: string; name: string }; score: number; length: number } | null = null;

    for (const bank of liveBanks) {
        const normalizedName = normalizeBankText(bank.name);
        if (!normalizedName) continue;

        let score = 0;
        for (const rawAlias of knownBank.aliases) {
            const alias = normalizeBankText(rawAlias);
            if (alias.length < 3 || /^\d+$/.test(alias)) continue;
            if (normalizedName === alias) {
                score = Math.max(score, 120 + alias.length);
            } else if (containsPhrase(normalizedName, alias)) {
                score = Math.max(score, 80 + alias.length);
            }
        }

        if (!score && normalizedInput.length >= 3 && containsPhrase(normalizedName, normalizedInput)) {
            score = 70 + normalizedInput.length;
        }

        if (!score) continue;

        if (!mentionsSpecialVariant && /(mobile|wallet|ease|xpress|microfinance|mfb|pocket|money)/.test(normalizedName)) {
            score -= 35;
        }
        if (normalizedName.startsWith(`${normalizedInput} `) || normalizedName === normalizedInput) {
            score += 5;
        }

        if (
            !best ||
            score > best.score ||
            (score === best.score && normalizedName.length < best.length)
        ) {
            best = { bank, score, length: normalizedName.length };
        }
    }

    return best && best.score >= 45 ? best.bank : null;
}

function findGenericLiveBank(
    liveBanks: Array<{ code: string; name: string }>,
    normalizedInput: string,
    mentionsSpecialVariant: boolean
): { code: string; name: string } | null {
    let best: { bank: { code: string; name: string }; score: number; length: number } | null = null;
    let fuzzyBest: { bank: { code: string; name: string }; dist: number; length: number } | null = null;

    for (const bank of liveBanks) {
        const normalizedName = normalizeBankText(bank.name);
        if (!normalizedName) continue;

        const tokens = normalizedName.split(' ').filter(Boolean);
        const significantTokens = tokens.filter((t) => !GENERIC_BANK_WORDS.has(t));
        const firstMeaningful = significantTokens[0] || tokens[0] || '';

        let score = 0;
        if (normalizedName === normalizedInput) score = 120;
        else if (normalizedName.startsWith(`${normalizedInput} `)) score = 95;
        else if (normalizedInput.length >= 3 && containsPhrase(normalizedName, normalizedInput)) score = 85;
        else if (firstMeaningful && firstMeaningful === normalizedInput) score = 90;
        else if (normalizedInput.length >= 3 && firstMeaningful && containsPhrase(normalizedInput, firstMeaningful)) score = 80;

        if (score > 0) {
            if (!mentionsSpecialVariant && /(mobile|wallet|ease|xpress|microfinance|mfb|pocket|money)/.test(normalizedName)) {
                score -= 35;
            }
            if (!best || score > best.score || (score === best.score && normalizedName.length < best.length)) {
                best = { bank, score, length: normalizedName.length };
            }
        }

        if (normalizedInput.length >= 4) {
            const candidates = [normalizedName, firstMeaningful].filter((c) => c.length >= 4);
            let minDist = Infinity;
            for (const candidate of candidates) {
                if (Math.abs(candidate.length - normalizedInput.length) > 2) continue;
                minDist = Math.min(minDist, levenshtein(normalizedInput, candidate));
            }
            if (minDist <= 2) {
                const penalized = !mentionsSpecialVariant && /(mobile|wallet|ease|xpress|microfinance|mfb|pocket|money)/.test(normalizedName);
                const effective = minDist + (penalized ? 2 : 0);
                if (effective <= 2 && (!fuzzyBest || effective < fuzzyBest.dist || (effective === fuzzyBest.dist && normalizedName.length < fuzzyBest.length))) {
                    fuzzyBest = { bank, dist: effective, length: normalizedName.length };
                }
            }
        }
    }

    if (best && best.score >= 45) return best.bank;
    return fuzzyBest?.bank || null;
}

export async function resolveBankFromText(
    input: string
): Promise<{ code: string; name: string; accountNumber: string } | null> {
    const raw = String(input || '').trim();
    const accMatch = raw.match(/\b(\d{10}|\d{3}[ -]\d{3}[ -]\d{4})\b/);
    if (!accMatch) return null;

    const accountNumber = accMatch[1].replace(/\D/g, '');
    if (accountNumber.length !== 10) return null;

    const bankTextRaw = raw.replace(accMatch[0], ' ');
    const normalizedInput = normalizeBankText(bankTextRaw);
    if (!normalizedInput) return null;

    const mentionsSpecialVariant = /(mobile|wallet|ease|xpress|microfinance|mfb|pocket|money|diamond|alat)/.test(normalizedInput);

    // 1. Fetch live bank list for the active payment provider (never throw if gateway is down)
    let liveBanks: Array<{ code: string; name: string }> = [];
    try {
        liveBanks = await PaymentProvider.getNigerianBanks();
    } catch (error: any) {
        logger.warn('Failed to fetch live bank list; using built-in bank matching', {
            error: error?.message
        });
        liveBanks = [];
    }

    // 2. Match known Nigerian bank aliases (exact, phrase and typo-tolerant)
    let knownMatch: { bank: (typeof NIGERIAN_BANKS)[number]; score: number } | null = null;
    for (const bank of NIGERIAN_BANKS) {
        let score = 0;
        for (const rawAlias of bank.aliases) {
            const alias = normalizeBankText(rawAlias);
            if (alias.length < 3 || /^\d+$/.test(alias)) continue;
            if (normalizedInput === alias) {
                score = Math.max(score, 110 + alias.length);
            } else if (containsPhrase(normalizedInput, alias)) {
                score = Math.max(score, 85 + alias.length);
            } else if (
                !normalizedInput.includes(' ') &&
                !alias.includes(' ') &&
                normalizedInput.length >= 4 &&
                alias.length >= 4 &&
                Math.abs(alias.length - normalizedInput.length) <= 2
            ) {
                const dist = levenshtein(normalizedInput, alias);
                if (dist <= 2) score = Math.max(score, 60 - dist);
            }
        }
        if (score > 0 && (!knownMatch || score > knownMatch.score)) {
            knownMatch = { bank, score };
        }
    }

    if (knownMatch) {
        if (liveBanks.length > 0) {
            const liveMatch = findLiveBankForKnownBank(liveBanks, knownMatch.bank, normalizedInput, mentionsSpecialVariant);
            if (liveMatch) {
                return { code: liveMatch.code, name: liveMatch.name.trim(), accountNumber };
            }
        }

        const provider = PaymentProvider.activeProvider;
        const code = knownMatch.bank.codes[provider] || knownMatch.bank.codes.FLUTTERWAVE;
        return { code, name: knownMatch.bank.name, accountNumber };
    }

    // 3. Generic live bank name matching (other banks not in the built-in list)
    if (liveBanks.length > 0) {
        const liveMatch = findGenericLiveBank(liveBanks, normalizedInput, mentionsSpecialVariant);
        if (liveMatch) {
            return { code: liveMatch.code, name: liveMatch.name.trim(), accountNumber };
        }
    }

    // 4. Explicit bank code fallback (e.g. "058 0123456789")
    const codeMatch = normalizedInput.match(/\b(\d{3,6})\b/);
    if (codeMatch) {
        return { code: codeMatch[1], name: `Bank (${codeMatch[1]})`, accountNumber };
    }

    return null;
}

export function normalizeNgPhone(raw: string): string {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    const digits = trimmed.replace(/\D/g, '');
    if (digits.startsWith('0') && digits.length === 11) {
        return `234${digits.slice(1)}`;
    }
    return digits || trimmed;
}

async function tryRedis<T>(operation: () => Promise<T>): Promise<T | null> {
    try {
        await withTimeout(ensureRedisConnected(), REDIS_OP_TIMEOUT_MS, 'Redis connect');
        return await withTimeout(operation(), REDIS_OP_TIMEOUT_MS, 'Redis command');
    } catch {
        return null;
    }
}

export async function getBotSession(userKey: string): Promise<BotSession> {
    const inMemory = memorySessions.get(userKey);
    if (inMemory && Date.now() - inMemory.updatedAt < SESSION_TTL_SEC * 1000) {
        return inMemory;
    }
    if (inMemory) memorySessions.delete(userKey);

    const raw = await tryRedis(() => redisClient.get(`wabot:sess:${userKey}`));
    if (raw) {
        try {
            const parsed = JSON.parse(raw) as BotSession;
            memorySessions.set(userKey, parsed);
            return parsed;
        } catch {
            // ignore malformed cache entry and fall through
        }
    }

    return { step: 'IDLE', data: {}, updatedAt: Date.now() };
}

export async function setBotSession(userKey: string, step: BotSession['step'], data: Record<string, any> = {}): Promise<void> {
    const session: BotSession = { step, data, updatedAt: Date.now() };
    memorySessions.set(userKey, session);
    await tryRedis(async () => {
        await redisClient.set(`wabot:sess:${userKey}`, JSON.stringify(session), { EX: SESSION_TTL_SEC });
        return true;
    });
}

export async function clearBotSession(userKey: string): Promise<void> {
    memorySessions.delete(userKey);
    await tryRedis(async () => {
        await redisClient.del(`wabot:sess:${userKey}`);
        return true;
    });
}
