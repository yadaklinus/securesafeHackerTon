export const isNetworkError = (error: any): boolean => {
    const timeoutCodes = ['ECONNABORTED', 'ETIMEDOUT', 'ERR_NETWORK', 'ECONNRESET', 'ENOTFOUND'];
    if (error.code && timeoutCodes.includes(error.code)) {
        return true;
    }
    const message = error.message?.toLowerCase() || '';
    if (message.includes('timeout') || message.includes('network error') || message.includes('econnrefused')) {
        return true;
    }
    return false;
};

export const safeRefund = async (prisma: any, userId: string, amount: number, transactionId: string): Promise<boolean> => {
    let attempts = 0;
    const maxAttempts = 3;
    const delay = (ms: number) => new Promise(res => setTimeout(res, ms));

    while (attempts < maxAttempts) {
        try {
            const txn = await prisma.transaction.findUnique({
                where: { id: transactionId },
                select: { status: true, metadata: true }
            });

            if (txn?.status === 'FAILED' || txn?.status === 'REVERSED') return true;

            await prisma.$transaction(async (tx: any) => {
                await tx.transaction.update({
                    where: { id: transactionId },
                    data: {
                        status: 'FAILED',
                        metadata: { ...(txn?.metadata || {}), isRefunded: true }
                    }
                });

                const wallet = await tx.wallet.findUnique({ where: { userId } });
                if (wallet) {
                    await tx.wallet.update({
                        where: { id: wallet.id },
                        data: { balance: { increment: amount } }
                    });
                }
            }, { timeout: 15000 });

            return true;
        } catch {
            attempts++;
            if (attempts < maxAttempts) await delay(1000 * attempts);
        }
    }
    return false;
};
