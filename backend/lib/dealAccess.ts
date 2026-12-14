import { normalizePhone } from '@/lib/magicLink';

export type DealParticipantRole = 'BUYER' | 'SELLER' | 'ADMIN';

interface AccessUser {
    id: string;
    phone?: string | null;
    whatsappId?: string | null;
    isStaff?: boolean;
}

interface DealPhones {
    buyerId?: string | null;
    sellerId?: string | null;
    buyerPhone: string;
    sellerPhone: string;
}

export function samePhone(a?: string | null, b?: string | null): boolean {
    if (!a || !b) return false;
    const left = normalizePhone(a);
    const right = normalizePhone(b);
    return Boolean(left) && left === right;
}

/**
 * Resolves the authenticated user's relationship to a deal. Web routes use
 * this so one account cannot read, release, dispatch, or dispute another
 * account's escrow deal.
 */
export function getDealParticipantRole(
    deal: DealPhones,
    user?: AccessUser | null
): DealParticipantRole | null {
    if (!user) return null;
    if (user.isStaff) return 'ADMIN';
    if (deal.buyerId && deal.buyerId === user.id) return 'BUYER';
    if (deal.sellerId && deal.sellerId === user.id) return 'SELLER';

    const userPhones = [user.phone, user.whatsappId].filter(Boolean) as string[];
    for (const phone of userPhones) {
        if (samePhone(phone, deal.buyerPhone)) return 'BUYER';
        if (samePhone(phone, deal.sellerPhone)) return 'SELLER';
    }

    return null;
}
