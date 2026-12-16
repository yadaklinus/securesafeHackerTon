import crypto from 'crypto';
import prisma from '@/lib/prisma';
import { deterministicHash } from '@/lib/crypto';
import { buildWebUrl } from '@/lib/magicLink';
import { PaymentProvider } from '@/services/paymentProvider';

export class VendorProvider {
    static generateVendorCode(businessName: string, phone: string): string {
        const slug = businessName
            .toUpperCase()
            .replace(/[^A-Z0-9]+/g, '-')
            .replace(/^-|-$/g, '')
            .slice(0, 14);
        const suffix = phone.slice(-4);
        return `${slug || 'VENDOR'}-${suffix}`;
    }

    static buildWaMeLink(vendorCodeOrUsername: string): string {
        const botNumber = (process.env.WHATSAPP_BOT_PHONE || '2348000000000').replace(/\D/g, '');
        return `https://wa.me/${botNumber}?text=${encodeURIComponent(`ORDER FROM ${vendorCodeOrUsername}`)}`;
    }

    static buildSellerOnboardingLink(): string {
        const botNumber = (process.env.WHATSAPP_BOT_PHONE || '2348000000000').replace(/\D/g, '');
        return `https://wa.me/${botNumber}?text=${encodeURIComponent('3')}`;
    }

    static buildProductLink(username: string, itemTitle: string, amount: number): string {
        const botNumber = (process.env.WHATSAPP_BOT_PHONE || '2348000000000').replace(/\D/g, '');
        const text = `BUY ${itemTitle} FROM @${username} FOR ${amount}`;
        return `https://wa.me/${botNumber}?text=${encodeURIComponent(text)}`;
    }

    static async resolveAndRegisterPayout(
        userId: string,
        payload: {
            phone: string;
            businessName?: string;
            socialHandle?: string;
            bankCode: string;
            bankName: string;
            accountNumber: string;
        }
    ) {
        const resolved = await PaymentProvider.resolveBankAccount(payload.accountNumber, payload.bankCode);
        const recipientCode = await PaymentProvider.createTransferRecipient(
            resolved.accountName,
            payload.accountNumber,
            payload.bankCode
        );

        const existing = await prisma.vendorProfile.findUnique({ where: { userId } });
        const accountChanged = existing && existing.accountNumber && existing.accountNumber !== payload.accountNumber;

        const vendorCode = existing?.vendorCode || this.generateVendorCode(payload.businessName || resolved.accountName, payload.phone);
        const magicBoardToken = existing?.magicBoardToken || crypto.randomBytes(16).toString('hex');

        const profile = await prisma.vendorProfile.upsert({
            where: { userId },
            create: {
                userId,
                vendorCode,
                businessName: payload.businessName || resolved.accountName,
                socialHandle: payload.socialHandle,
                phone: payload.phone,
                bankCode: payload.bankCode,
                bankName: payload.bankName,
                accountNumber: payload.accountNumber,
                resolvedAccountName: resolved.accountName,
                transferRecipientCode: recipientCode,
                magicBoardToken
            },
            update: {
                businessName: payload.businessName ?? undefined,
                socialHandle: payload.socialHandle ?? undefined,
                bankCode: payload.bankCode,
                bankName: payload.bankName,
                accountNumber: payload.accountNumber,
                resolvedAccountName: resolved.accountName,
                transferRecipientCode: recipientCode,
                magicBoardToken,
                accountRotationCount: accountChanged ? { increment: 1 } : undefined
            }
        });

        return {
            profile,
            waMeLink: this.buildWaMeLink(profile.vendorCode),
            magicBoardUrl: buildWebUrl(`/v/${profile.magicBoardToken}`)
        };
    }

    static async upgradeIdentityVerification(userId: string, type: 'BVN' | 'NIN', idNumber: string) {
        const profile = await prisma.vendorProfile.findUnique({ where: { userId } });
        if (!profile) {
            throw new Error('Vendor profile not found');
        }

        const verification = await PaymentProvider.verifyIdentity(
            type,
            idNumber,
            profile.resolvedAccountName || profile.businessName || ''
        );

        if (!verification.matched) {
            throw new Error(`${type} does not match the registered payout bank account holder.`);
        }

        const hash = deterministicHash(`${type}:${idNumber}`);
        return prisma.vendorProfile.update({
            where: { userId },
            data: {
                verificationLevel: type === 'BVN' ? 'BVN_MATCHED' : 'NIN_VERIFIED',
                ...(type === 'BVN' ? { bvnHash: hash } : { ninHash: hash })
            }
        });
    }

    /**
     * Progressive WhatsApp-native onboarding: allows ANY buyer/phone number to become a verified seller in 30s
     */
    static async onboardByWhatsAppPhone(
        phone: string,
        bankCode: string,
        accountNumber: string,
        businessName?: string,
        preferredUsername?: string,
        bankName?: string,
        whatsappId?: string
    ) {
        const stableWaId = whatsappId?.trim() || phone;
        const placeholderEmail = `${stableWaId.replace(/\D/g, '') || phone.replace(/\D/g, '')}@wa.secureship.ng`;
        let user = await prisma.user.findFirst({
            where: {
                OR: [
                    { phone },
                    { whatsappId: stableWaId },
                    { whatsappId: phone },
                    { email: placeholderEmail },
                    { email: `${phone.replace(/\D/g, '')}@wa.secureship.ng` }
                ]
            }
        });

        const cleanUsername = preferredUsername
            ? preferredUsername.toLowerCase().replace(/^@/, '').replace(/[^a-z0-9_]/g, '').slice(0, 24)
            : undefined;

        if (!user) {
            const slug = (businessName || `user${phone.slice(-4)}`)
                .toLowerCase()
                .replace(/[^a-z0-9_]/g, '')
                .slice(0, 16);
            const uniqueUsername = cleanUsername || `${slug || 'seller'}_${crypto.randomBytes(2).toString('hex')}`;

            user = await prisma.user.create({
                data: {
                    username: uniqueUsername,
                    email: placeholderEmail,
                    phone,
                    whatsappId: stableWaId,
                    fullName: businessName || `Seller ${phone.slice(-4)}`,
                    passwordHash: crypto.randomBytes(32).toString('hex'),
                    tier: 'SMART_USER'
                }
            });
        } else if (cleanUsername && user.username !== cleanUsername) {
            user = await prisma.user.update({
                where: { id: user.id },
                data: { username: cleanUsername }
            });
        }

        const res = await this.resolveAndRegisterPayout(user.id, {
            phone,
            businessName,
            bankCode,
            bankName: bankName || `Bank (${bankCode})`,
            accountNumber
        });

        return {
            ...res,
            username: user.username,
            waMeLink: this.buildWaMeLink(`@${user.username}`)
        };
    }
}
