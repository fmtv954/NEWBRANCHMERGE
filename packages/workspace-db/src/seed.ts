import type { PrismaClient } from '@prisma/client';

/**
 * Seeds the 3x wholesale markup PricingRateCard (66.7% service gross margin) for `Research Plus`.
 */
export const DEFAULT_PRICING_RATE_CARDS = [
  {
    operationKind: 'parallel_search_fast',
    displayName: 'Parallel Fast Search (L1)',
    wholesaleCostMicros: 1_000n, // $0.001
    retailChargeMicros: 3_000n, // $0.003 (3x)
    marginBps: 6667,
    unitLabel: 'per_search',
  },
  {
    operationKind: 'parallel_search_advanced',
    displayName: 'Parallel Advanced Deep Research (L2)',
    wholesaleCostMicros: 5_000n, // $0.005
    retailChargeMicros: 15_000n, // $0.015 (3x)
    marginBps: 6667,
    unitLabel: 'per_search',
  },
  {
    operationKind: 'parallel_extract_url',
    displayName: 'Parallel Clean Page Extract',
    wholesaleCostMicros: 1_000n, // $0.001
    retailChargeMicros: 3_000n, // $0.003 (3x)
    marginBps: 6667,
    unitLabel: 'per_url',
  },
  {
    operationKind: 'browserbase_session_minute',
    displayName: 'Managed Cloud Browser Session',
    wholesaleCostMicros: 3_333n, // $0.20/hr = $0.003333/min
    retailChargeMicros: 10_000n, // $0.60/hr = $0.010000/min (3x)
    marginBps: 6667,
    unitLabel: 'per_minute',
  },
] as const;

export async function seedPricingRateCards(prisma: PrismaClient): Promise<void> {
  for (const card of DEFAULT_PRICING_RATE_CARDS) {
    await prisma.pricingRateCard.upsert({
      where: { operationKind: card.operationKind },
      create: { ...card, active: true },
      update: {
        displayName: card.displayName,
        wholesaleCostMicros: card.wholesaleCostMicros,
        retailChargeMicros: card.retailChargeMicros,
        marginBps: card.marginBps,
        unitLabel: card.unitLabel,
        active: true,
      },
    });
  }
}

/**
 * Seeds a client-ready Competitive Brief sample project for first-time users so they can immediately
 * test Branch -> Table-Cell Merge -> Provenance Inspection -> Export without starting from a blank page.
 */
export async function ensureSampleWorkspaceProject(
  prisma: PrismaClient,
  userId: string,
): Promise<string> {
  const existing = await prisma.workspaceProject.findFirst({
    where: { userId, isSampleProject: true },
    select: { id: true },
  });
  if (existing) {
    return existing.id;
  }

  const project = await prisma.workspaceProject.create({
    data: {
      userId,
      title: 'Enterprise AI Search & Workspace — Competitive Brief',
      description:
        'Sample client engagement comparing Vendor Alpha, Vendor Beta, and Vendor Gamma across seat pricing, SOC 2 posture, and SSO controls.',
      instructions:
        'Cite primary vendor pricing pages and trust centers for every material claim. Highlight conflicts rather than averaging contradictory numbers.',
      defaultResearchMode: 'standard',
      defaultContextMode: 'smart',
      isSampleProject: true,
    },
  });

  const canvas = await prisma.canvasDocument.create({
    data: {
      projectId: project.id,
      userId,
      title: 'Client Deliverable — Vendor Comparison Matrix',
      version: 1,
    },
  });

  const introBlock = await prisma.canvasBlock.create({
    data: {
      canvasId: canvas.id,
      stableBlockId: 'sample_blk_0_heading',
      blockType: 'heading',
      orderIndex: 0,
      canonicalText: 'Executive Recommendation Summary',
      contentJson: {
        type: 'heading',
        props: { level: 2 },
        content: [{ type: 'text', text: 'Executive Recommendation Summary', styles: {} }],
      },
    },
  });

  const summaryBlock = await prisma.canvasBlock.create({
    data: {
      canvasId: canvas.id,
      stableBlockId: 'sample_blk_1_paragraph',
      blockType: 'paragraph',
      orderIndex: 1,
      canonicalText:
        'Vendor Alpha leads on deployment speed and SOC 2 Type II audit coverage, pending final verification of annual per-seat pricing.',
      contentJson: {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: 'Vendor Alpha leads on deployment speed and SOC 2 Type II audit coverage, pending final verification of annual per-seat pricing.',
            styles: {},
          },
          {
            type: 'citationBadge',
            props: {
              citationId: 'cit_sample_alpha_soc2',
              label: '[1]',
              status: 'supported',
            },
          },
        ],
      },
    },
  });

  const tableMarkdown = [
    '| Vendor | Monthly Seat Price | Security Posture | SSO Included |',
    '| --- | --- | --- | --- |',
    '| Vendor Alpha | $29 | SOC 2 Type II | Yes (SAML) |',
    '| Vendor Beta | $35 | ISO 27001 | Enterprise Add-on |',
  ].join('\n');

  const tableBlock = await prisma.canvasBlock.create({
    data: {
      canvasId: canvas.id,
      stableBlockId: 'sample_blk_2_table',
      blockType: 'table',
      orderIndex: 2,
      canonicalText: tableMarkdown,
      tableCellsJson: {
        headers: ['Vendor', 'Monthly Seat Price', 'Security Posture', 'SSO Included'],
        rows: [
          ['Vendor Alpha', '$29', 'SOC 2 Type II', 'Yes (SAML)'],
          ['Vendor Beta', '$35', 'ISO 27001', 'Enterprise Add-on'],
        ],
      },
    },
  });

  const evidence1 = await prisma.evidenceItem.create({
    data: {
      projectId: project.id,
      userId,
      title: 'Vendor Alpha Trust Center — SOC 2 Type II Attestation (2026)',
      url: 'https://trust.vendor-alpha.example/soc2',
      domain: 'trust.vendor-alpha.example',
      excerpt:
        'Vendor Alpha completed its annual SOC 2 Type II examination with zero exceptions across Security, Availability, and Confidentiality.',
      claimText: 'Vendor Alpha holds an active SOC 2 Type II attestation.',
      supportStatus: 'supported',
      confidence: 0.96,
      freshnessExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      providerKind: 'searxng',
      engineTag: 'searxng:brave',
    },
  });

  const evidence2 = await prisma.evidenceItem.create({
    data: {
      projectId: project.id,
      userId,
      title: 'Vendor Alpha Public Pricing Schedule — Annual Billing Update',
      url: 'https://vendor-alpha.example/pricing',
      domain: 'vendor-alpha.example',
      excerpt:
        'Pro Team seats bill at $19/seat/month on annual commitment (or $29/seat/month billed monthly), including SAML 2.0 SSO.',
      claimText: 'Annual Pro Team pricing is $19/seat/month vs $29 monthly.',
      supportStatus: 'supported',
      confidence: 0.94,
      freshnessExpiresAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
      providerKind: 'searxng',
      engineTag: 'searxng:duckduckgo',
    },
  });

  await prisma.evidenceLink.createMany({
    data: [
      {
        evidenceItemId: evidence1.id,
        canvasBlockId: summaryBlock.id,
        inlineCitationId: 'cit_sample_alpha_soc2',
        relationship: 'supports',
      },
      {
        evidenceItemId: evidence2.id,
        canvasBlockId: tableBlock.id,
        cellPath: 'r0c1',
        inlineCitationId: 'cit_sample_alpha_price',
        relationship: 'supports',
        note: 'Branch verified $19/mo annual commitment option.',
      },
    ],
  });

  const sampleBranch = await prisma.workspaceBranch.create({
    data: {
      projectId: project.id,
      userId,
      title: 'Verify Vendor Alpha Annual Seat Pricing ($19 vs $29)',
      status: 'active',
      executionMode: 'work',
      contextMode: 'smart',
      researchMode: 'standard',
      selectedQuoteText: '| Vendor Alpha | $29 | SOC 2 Type II | Yes (SAML) |',
      modelName: 'claude-sonnet-4-5',
      contextTelemetryJson: {
        strategy: 'warm_prefix_cache',
        estimatedSavingsPct: 89,
      },
    },
  });

  await prisma.derivedDocument.create({
    data: {
      projectId: project.id,
      canvasId: canvas.id,
      userId,
      title: '1-Page Client Decision Memo',
      templateKind: 'executive_brief',
      markdownContent:
        '# Client Decision Memo\n\n## Recommendation\nAdopt Vendor Alpha for the Q4 pilot.\n\n## Commercial Terms\nSeat pricing currently modeled at $29/month pending annual discount merge.',
      sectionsJson: [
        {
          id: 'sec_rec',
          title: 'Recommendation',
          upstreamBlockIds: [introBlock.id, summaryBlock.id],
        },
        { id: 'sec_pricing', title: 'Commercial Terms', upstreamBlockIds: [tableBlock.id] },
      ],
      staleSectionIds: [],
      upstreamBlockIds: [introBlock.id, summaryBlock.id, tableBlock.id],
    },
  });

  // Reference sampleBranch id in a starter annotation so the user sees branch-linked notes right away
  await prisma.passageAnnotation.create({
    data: {
      projectId: project.id,
      userId,
      conversationId: `sample_convo_${project.id}`,
      messageId: 'sample_msg_1',
      branchId: sampleBranch.id,
      quoteText: 'Vendor Alpha | $29',
      noteText: 'Check annual contract rate ($19/seat) before sending brief to CFO.',
      colorTag: 'amber',
    },
  });

  return project.id;
}
