import { redisClient, ensureRedisConnected } from '@/lib/redis';
import { PaymentProvider } from '@/services/paymentProvider';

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
        | 'PIN_SETUP_FIRST'
        | 'PIN_SETUP_CONFIRM'
        | 'MENU_LIST';
    data: Record<string, any>;
    updatedAt: number;
}

const memorySessions = new Map<string, BotSession>();
const SESSION_TTL_SEC = 1800; // 30 minutes

const NIGERIAN_BANKS: Array<{ code: string; name: string; aliases: string[] }> = [
    { code: '058', name: 'GTBank', aliases: ['gtb', 'gtbank', 'guaranty', '058'] },
    { code: '100004', name: 'OPay', aliases: ['opay', 'paycom', 'o-pay', '999992', '100004'] },
    { code: '100033', name: 'PalmPay', aliases: ['palmpay', 'palm', '999991', '100033'] },
    { code: '50515', name: 'Moniepoint', aliases: ['moniepoint', 'monie', '50515'] },
    { code: '090267', name: 'Kuda', aliases: ['kuda', 'kudabank', '50211', '090267'] },
    { code: '044', name: 'Access Bank', aliases: ['access', 'diamond', '044'] },
    { code: '033', name: 'UBA', aliases: ['uba', 'united bank', '033'] },
    { code: '057', name: 'Zenith Bank', aliases: ['zenith', '057'] },
    { code: '011', name: 'First Bank', aliases: ['firstbank', 'first bank', 'fbn', '011'] },
    { code: '070', name: 'Fidelity Bank', aliases: ['fidelity', '070'] },
    { code: '035', name: 'Wema Bank', aliases: ['wema', 'alat', '035'] },
    { code: '221', name: 'Stanbic IBTC', aliases: ['stanbic', '221'] },
    { code: '232', name: 'Sterling Bank', aliases: ['sterling', '232'] },
    { code: '032', name: 'Union Bank', aliases: ['union', '032'] },
    { code: '050', name: 'Ecobank', aliases: ['eco', 'ecobank', '050'] },
    { code: '214', name: 'FCMB', aliases: ['fcmb', '214'] }
];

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

export async function resolveBankFromText(
    input: string
): Promise<{ code: string; name: string; accountNumber: string } | null> {
    const accMatch = input.match(/\b(\d{10})\b/);
    if (!accMatch) return null;

    const accountNumber = accMatch[1];
    const bankText = input.replace(accountNumber, '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').trim();
    if (!bankText) return null;

    // 1. Check live Flutterwave /v3/banks/NG list first (exact + fuzzy typo match)
    const liveBanks = await PaymentProvider.getNigerianBanks();
    if (liveBanks.length > 0) {
        for (const b of liveBanks) {
            const bLower = b.name.toLowerCase();
            if (bLower.includes(bankText) || bankText.includes(bLower.split(' ')[0])) {
                return { code: b.code, name: b.name, accountNumber };
            }
        }
        // Fuzzy match against live bank names (tolerates typos like "opey", "gtbnk", "acess")
        let best: { code: string; name: string; dist: number } | null = null;
        for (const b of liveBanks) {
            const firstWord = b.name.toLowerCase().split(/[\s(]/)[0];
            const dist = Math.min(levenshtein(bankText, firstWord), levenshtein(bankText, b.name.toLowerCase()));
            if (dist <= 2 && (!best || dist < best.dist)) {
                best = { code: b.code, name: b.name, dist };
            }
        }
        if (best) return { code: best.code, name: best.name, accountNumber };
    }

    // 2. Fallback alias + fuzzy match on built-in Nigerian banks
    for (const bank of NIGERIAN_BANKS) {
        if (bank.aliases.some((alias) => bankText.includes(alias))) {
            return { code: bank.code, name: bank.name, accountNumber };
        }
    }

    for (const bank of NIGERIAN_BANKS) {
        for (const alias of bank.aliases) {
            if (alias.length >= 3 && levenshtein(bankText, alias) <= 2) {
                return { code: bank.code, name: bank.name, accountNumber };
            }
        }
    }

    const codeMatch = bankText.match(/\b(\d{3,6})\b/);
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

export async function getBotSession(userKey: string): Promise<BotSession> {
    try {
        await ensureRedisConnected();
        const raw = await redisClient.get(`wabot:sess:${userKey}`);
        if (raw) return JSON.parse(raw) as BotSession;
    } catch {
        // fall back to memory
    }

    return memorySessions.get(userKey) || { step: 'IDLE', data: {}, updatedAt: Date.now() };
}

export async function setBotSession(userKey: string, step: BotSession['step'], data: Record<string, any> = {}): Promise<void> {
    const session: BotSession = { step, data, updatedAt: Date.now() };
    memorySessions.set(userKey, session);
    try {
        await ensureRedisConnected();
        await redisClient.set(`wabot:sess:${userKey}`, JSON.stringify(session), { EX: SESSION_TTL_SEC });
    } catch {
        // memory fallback already set
    }
}

export async function clearBotSession(userKey: string): Promise<void> {
    memorySessions.delete(userKey);
    try {
        await ensureRedisConnected();
        await redisClient.del(`wabot:sess:${userKey}`);
    } catch {
        // ignore
    }
}
