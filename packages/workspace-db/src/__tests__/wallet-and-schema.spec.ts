import pg from 'pg';
import {
  closeWorkspacePrisma,
  creditWalletFromPrepaidPack,
  ensureBillingAccountAndWallet,
  ensureSampleWorkspaceProject,
  ensureWorkspacePostgresSchema,
  getWorkspaceDatabaseUrl,
  getWorkspacePrisma,
  refundAtomicWalletHold,
  reserveAtomicWalletHold,
  seedPricingRateCards,
  settleAtomicWalletHold,
  signWorkspaceRunToken,
  verifyWorkspaceRunToken,
} from '../index.js';

describe('@librechat/workspace-db (?schema=workspace isolation & atomic wallet)', () => {
  const testUserId = `test_user_${Date.now()}`;

  beforeAll(async () => {
    await ensureWorkspacePostgresSchema();
    const prisma = getWorkspacePrisma();
    await seedPricingRateCards(prisma);
  });

  afterAll(async () => {
    const prisma = getWorkspacePrisma();
    await prisma.workspaceProject.deleteMany({ where: { userId: testUserId } });
    await prisma.workspaceBillingAccount.deleteMany({ where: { userId: testUserId } });
    await closeWorkspacePrisma();
  });

  it('creates tables strictly inside workspace schema and leaves public schema clean', async () => {
    const parsed = new URL(getWorkspaceDatabaseUrl());
    parsed.searchParams.delete('schema');
    const client = new pg.Client({ connectionString: parsed.toString() });
    await client.connect();
    try {
      const wsTables = await client.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'workspace' ORDER BY tablename`,
      );
      const names = wsTables.rows.map((r) => r.tablename);
      expect(names).toContain('WorkspaceProject');
      expect(names).toContain('ResearchPlusWallet');
      expect(names).toContain('EvidenceLink');

      const publicLeak = await client.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = 'WorkspaceProject'`,
      );
      expect(publicLeak.rows).toHaveLength(0);
    } finally {
      await client.end();
    }
  });

  it('grants one-time $0.50 starter credit to verified user, prevents double-credit on same paymentIntentId, and prevents concurrent overdraft', async () => {
    const prisma = getWorkspacePrisma();

    // 1. Starter credit ($0.50 = 500_000 micros)
    const { summary } = await ensureBillingAccountAndWallet(prisma, {
      userId: testUserId,
      emailVerified: true,
      ipAddress: '203.0.113.42',
    });
    expect(summary.balanceMicros).toBe('500000');
    expect(summary.starterCreditGranted).toBe(true);

    // 2. Idempotent Stripe pack credit ($10 = 10_000_000 micros)
    const firstCredit = await creditWalletFromPrepaidPack(prisma, {
      userId: testUserId,
      amountMicros: 10_000_000n,
      paymentIntentId: `pi_test_${testUserId}`,
      description: 'Research Plus $10 Pack',
    });
    expect(firstCredit.credited).toBe(true);
    expect(firstCredit.balanceAfterMicros).toBe(10_500_000n);

    const replayCredit = await creditWalletFromPrepaidPack(prisma, {
      userId: testUserId,
      amountMicros: 10_000_000n,
      paymentIntentId: `pi_test_${testUserId}`,
      description: 'Research Plus $10 Pack Replay',
    });
    expect(replayCredit.credited).toBe(false);
    expect(replayCredit.balanceAfterMicros).toBe(10_500_000n);

    // 3. Concurrent race: try 5 parallel holds of 4_000_000 micros against 10_500_000 balance -> max 2 can succeed!
    const attempts = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        reserveAtomicWalletHold(prisma, {
          userId: testUserId,
          operationKey: `race_${testUserId}_${idx}`,
          operationKind: 'parallel_search_advanced',
          billingRoute: 'research_plus',
          estimatedMicros: 4_000_000n,
        }),
      ),
    );
    const succeeded = attempts.filter((a) => a.ok);
    const rejected = attempts.filter((a) => !a.ok);
    expect(succeeded).toHaveLength(2);
    expect(rejected).toHaveLength(3);

    // Settle first hold and refund second hold
    if (succeeded[0]?.ok) {
      const settled = await settleAtomicWalletHold(prisma, {
        holdId: succeeded[0].holdId,
        supplierCostMicros: 5_000n,
        customerChargeMicros: 15_000n,
        providerRequestId: 'req_1',
        description: 'Parallel Advanced L2 query',
      });
      expect(settled.settled).toBe(true);
    }
    if (succeeded[1]?.ok) {
      const refunded = await refundAtomicWalletHold(prisma, succeeded[1].holdId);
      expect(refunded.refunded).toBe(true);
    }

    const walletAfter = await prisma.researchPlusWallet.findUniqueOrThrow({
      where: { userId: testUserId },
    });
    expect(walletAfter.heldMicros).toBe(0n);
    expect(walletAfter.balanceMicros).toBe(10_485_000n);
  });

  it('seeds sample Competitive Brief project and signs/verifies WorkspaceRunTokens', async () => {
    const prisma = getWorkspacePrisma();
    const projectId = await ensureSampleWorkspaceProject(prisma, testUserId);
    expect(projectId).toBeTruthy();

    const token = signWorkspaceRunToken({
      sub: testUserId,
      scope: 'workspace_work_run',
      projectId,
    });
    const verified = verifyWorkspaceRunToken(token);
    expect(verified?.sub).toBe(testUserId);
    expect(verified?.projectId).toBe(projectId);
  });
});
