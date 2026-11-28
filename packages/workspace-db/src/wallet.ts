import crypto from 'node:crypto';
import type { PrismaClient } from '@prisma/client';

export const STARTER_RESEARCH_PLUS_MICROS = 500_000n; // $0.50 one-time verified starter balance

export interface WalletSummaryDto {
  planTier: string;
  subscriptionStatus: string;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: string | null;
  desktopLicenseActive: boolean;
  balanceMicros: string;
  heldMicros: string;
  availableMicros: string;
  availableUsd: string;
  starterCreditGranted: boolean;
}

export function formatMicrosAsUsd(micros: bigint): string {
  const negative = micros < 0n;
  const abs = negative ? -micros : micros;
  const dollars = abs / 1_000_000n;
  const frac = (abs % 1_000_000n).toString().padStart(6, '0').slice(0, 4);
  const trimmedFrac = frac.replace(/0+$/, '');
  const formatted =
    trimmedFrac.length <= 2 ? `${dollars}.${frac.slice(0, 2)}` : `${dollars}.${trimmedFrac}`;
  return negative ? `-$${formatted}` : `$${formatted}`;
}

export async function ensureBillingAccountAndWallet(
  prisma: PrismaClient,
  input: {
    userId: string;
    emailVerified?: boolean;
    ipAddress?: string | null;
  },
): Promise<{
  accountId: string;
  walletId: string;
  summary: WalletSummaryDto;
}> {
  const ipHash = input.ipAddress
    ? crypto.createHash('sha256').update(`ws_ip:${input.ipAddress}`).digest('hex')
    : null;

  return prisma.$transaction(async (tx) => {
    let account = await tx.workspaceBillingAccount.findUnique({
      where: { userId: input.userId },
      include: { wallet: true },
    });

    if (!account) {
      // Anti-farming check: max 3 starter grants per IP hash in 24h, and only when email/OAuth is verified
      let grantStarter = Boolean(input.emailVerified);
      if (grantStarter && ipHash) {
        const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const recentFromIp = await tx.workspaceBillingAccount.count({
          where: {
            starterGrantIpHash: ipHash,
            starterCreditGrantedAt: { gte: since },
          },
        });
        if (recentFromIp >= 3) {
          grantStarter = false;
        }
      }

      const initialMicros = grantStarter ? STARTER_RESEARCH_PLUS_MICROS : 0n;
      account = await tx.workspaceBillingAccount.create({
        data: {
          userId: input.userId,
          planTier: 'free',
          subscriptionStatus: 'none',
          starterCreditGrantedAt: grantStarter ? new Date() : null,
          starterGrantIpHash: grantStarter ? ipHash : null,
          wallet: {
            create: {
              userId: input.userId,
              balanceMicros: initialMicros,
              heldMicros: 0n,
              lifetimeCreditedMicros: initialMicros,
              lifetimeSpentMicros: 0n,
              ...(grantStarter
                ? {
                    ledgerEntries: {
                      create: {
                        entryKind: 'starter_grant',
                        amountMicros: initialMicros,
                        balanceAfterMicros: initialMicros,
                        description: 'One-time $0.50 Research Plus verified-account starter credit',
                      },
                    },
                  }
                : {}),
            },
          },
        },
        include: { wallet: true },
      });
    } else if (!account.wallet) {
      const createdWallet = await tx.researchPlusWallet.create({
        data: {
          billingAccountId: account.id,
          userId: input.userId,
          balanceMicros: 0n,
          heldMicros: 0n,
        },
      });
      account = { ...account, wallet: createdWallet };
    }

    const wallet = account.wallet!;
    const availableMicros = wallet.balanceMicros - wallet.heldMicros;

    return {
      accountId: account.id,
      walletId: wallet.id,
      summary: {
        planTier: account.planTier,
        subscriptionStatus: account.subscriptionStatus,
        cancelAtPeriodEnd: account.cancelAtPeriodEnd,
        currentPeriodEnd: account.currentPeriodEnd?.toISOString() ?? null,
        desktopLicenseActive: Boolean(account.desktopLicenseKey),
        balanceMicros: wallet.balanceMicros.toString(),
        heldMicros: wallet.heldMicros.toString(),
        availableMicros: availableMicros.toString(),
        availableUsd: formatMicrosAsUsd(availableMicros),
        starterCreditGranted: Boolean(account.starterCreditGrantedAt),
      },
    };
  });
}

/**
 * Atomically reserves `estimatedMicros` on `ResearchPlusWallet` using row-level `SELECT ... FOR UPDATE`
 * inside an interactive transaction so concurrent requests can never overdraft `balanceMicros`.
 */
export async function reserveAtomicWalletHold(
  prisma: PrismaClient,
  input: {
    userId: string;
    operationKey: string;
    operationKind: string;
    billingRoute: string;
    estimatedMicros: bigint;
  },
): Promise<
  | { ok: true; holdId: string; alreadyExisted: boolean; availableAfterMicros: bigint }
  | { ok: false; reason: 'insufficient_research_plus_balance'; availableMicros: bigint }
> {
  await ensureBillingAccountAndWallet(prisma, { userId: input.userId });

  return prisma.$transaction(async (tx) => {
    const existing = await tx.walletHold.findUnique({
      where: { operationKey: input.operationKey },
    });
    if (existing) {
      const wallet = await tx.researchPlusWallet.findUniqueOrThrow({
        where: { id: existing.walletId },
      });
      return {
        ok: true,
        holdId: existing.id,
        alreadyExisted: true,
        availableAfterMicros: wallet.balanceMicros - wallet.heldMicros,
      };
    }

    // Row-level lock on ResearchPlusWallet to serialize concurrent reservations
    const lockedRows = await tx.$queryRaw<
      Array<{ id: string; balanceMicros: bigint; heldMicros: bigint }>
    >`SELECT "id", "balanceMicros", "heldMicros" FROM "workspace"."ResearchPlusWallet" WHERE "userId" = ${input.userId} FOR UPDATE`;

    const row = lockedRows[0];
    if (!row) {
      return {
        ok: false,
        reason: 'insufficient_research_plus_balance',
        availableMicros: 0n,
      };
    }

    const available = BigInt(row.balanceMicros) - BigInt(row.heldMicros);
    if (input.billingRoute === 'research_plus' && available < input.estimatedMicros) {
      return {
        ok: false,
        reason: 'insufficient_research_plus_balance',
        availableMicros: available,
      };
    }

    const holdAmount = input.billingRoute === 'research_plus' ? input.estimatedMicros : 0n;
    const updatedWallet = await tx.researchPlusWallet.update({
      where: { id: row.id },
      data: {
        heldMicros: { increment: holdAmount },
      },
    });

    const hold = await tx.walletHold.create({
      data: {
        walletId: row.id,
        operationKey: input.operationKey,
        operationKind: input.operationKind,
        billingRoute: input.billingRoute,
        heldMicros: holdAmount,
        status: 'held',
      },
    });

    return {
      ok: true,
      holdId: hold.id,
      alreadyExisted: false,
      availableAfterMicros: updatedWallet.balanceMicros - updatedWallet.heldMicros,
    };
  });
}

export async function settleAtomicWalletHold(
  prisma: PrismaClient,
  input: {
    holdId: string;
    supplierCostMicros: bigint;
    customerChargeMicros: bigint;
    providerRequestId?: string | null;
    description: string;
  },
): Promise<{ settled: boolean; balanceAfterMicros: bigint }> {
  return prisma.$transaction(async (tx) => {
    const hold = await tx.walletHold.findUniqueOrThrow({ where: { id: input.holdId } });
    if (hold.status === 'settled' || hold.status === 'refunded') {
      const w = await tx.researchPlusWallet.findUniqueOrThrow({ where: { id: hold.walletId } });
      return { settled: false, balanceAfterMicros: w.balanceMicros };
    }

    await tx.$queryRaw`SELECT "id" FROM "workspace"."ResearchPlusWallet" WHERE "id" = ${hold.walletId} FOR UPDATE`;

    const charge = hold.billingRoute === 'research_plus' ? input.customerChargeMicros : 0n;
    const updatedWallet = await tx.researchPlusWallet.update({
      where: { id: hold.walletId },
      data: {
        heldMicros: { decrement: hold.heldMicros },
        balanceMicros: { decrement: charge },
        lifetimeSpentMicros: { increment: charge },
      },
    });

    await tx.walletHold.update({
      where: { id: hold.id },
      data: {
        supplierCostMicros: input.supplierCostMicros,
        customerChargeMicros: input.customerChargeMicros,
        settledMicros: charge,
        providerRequestId: input.providerRequestId ?? null,
        status: 'settled',
      },
    });

    if (charge > 0n) {
      await tx.walletLedgerEntry.create({
        data: {
          walletId: hold.walletId,
          entryKind: 'research_debit',
          amountMicros: -charge,
          balanceAfterMicros: updatedWallet.balanceMicros,
          holdId: hold.id,
          description: input.description,
        },
      });
    }

    return { settled: true, balanceAfterMicros: updatedWallet.balanceMicros };
  });
}

export async function refundAtomicWalletHold(
  prisma: PrismaClient,
  holdId: string,
): Promise<{ refunded: boolean }> {
  return prisma.$transaction(async (tx) => {
    const hold = await tx.walletHold.findUniqueOrThrow({ where: { id: holdId } });
    if (hold.status === 'settled' || hold.status === 'refunded') {
      return { refunded: false };
    }

    await tx.$queryRaw`SELECT "id" FROM "workspace"."ResearchPlusWallet" WHERE "id" = ${hold.walletId} FOR UPDATE`;

    await tx.researchPlusWallet.update({
      where: { id: hold.walletId },
      data: {
        heldMicros: { decrement: hold.heldMicros },
      },
    });

    await tx.walletHold.update({
      where: { id: hold.id },
      data: {
        supplierCostMicros: 0n,
        customerChargeMicros: 0n,
        settledMicros: 0n,
        status: 'refunded',
      },
    });

    return { refunded: true };
  });
}

/**
 * Idempotently credits a prepaid Research Plus pack using `@unique paymentIntentId` / `checkoutSessionId`.
 */
export async function creditWalletFromPrepaidPack(
  prisma: PrismaClient,
  input: {
    userId: string;
    amountMicros: bigint;
    paymentIntentId?: string | null;
    checkoutSessionId?: string | null;
    description: string;
  },
): Promise<{ credited: boolean; balanceAfterMicros: bigint }> {
  const { walletId } = await ensureBillingAccountAndWallet(prisma, { userId: input.userId });

  return prisma.$transaction(async (tx) => {
    if (input.paymentIntentId) {
      const dup = await tx.walletLedgerEntry.findUnique({
        where: { paymentIntentId: input.paymentIntentId },
      });
      if (dup) {
        return { credited: false, balanceAfterMicros: dup.balanceAfterMicros };
      }
    }
    if (input.checkoutSessionId) {
      const dup = await tx.walletLedgerEntry.findUnique({
        where: { checkoutSessionId: input.checkoutSessionId },
      });
      if (dup) {
        return { credited: false, balanceAfterMicros: dup.balanceAfterMicros };
      }
    }

    await tx.$queryRaw`SELECT "id" FROM "workspace"."ResearchPlusWallet" WHERE "id" = ${walletId} FOR UPDATE`;

    const updated = await tx.researchPlusWallet.update({
      where: { id: walletId },
      data: {
        balanceMicros: { increment: input.amountMicros },
        lifetimeCreditedMicros: { increment: input.amountMicros },
      },
    });

    await tx.walletLedgerEntry.create({
      data: {
        walletId,
        entryKind: 'prepaid_pack_credit',
        amountMicros: input.amountMicros,
        balanceAfterMicros: updated.balanceMicros,
        paymentIntentId: input.paymentIntentId ?? null,
        checkoutSessionId: input.checkoutSessionId ?? null,
        description: input.description,
      },
    });

    return { credited: true, balanceAfterMicros: updated.balanceMicros };
  });
}
