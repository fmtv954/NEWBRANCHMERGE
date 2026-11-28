import crypto from 'node:crypto';
import type { Router, Request, Response } from 'express';
import Stripe from 'stripe';
import { z } from 'zod';
import {
  creditWalletFromPrepaidPack,
  ensureBillingAccountAndWallet,
  getWorkspacePrisma,
} from '@librechat/workspace-db';
import { registerStripeWebhookDelegate } from '../webhook-registry.js';
import type { AuthenticatedWorkspaceRequest, LibreChatBridgeDeps } from '../types.js';

export const RESEARCH_PLUS_PREPAID_PACKS = {
  pack_5: {
    packId: 'pack_5',
    label: 'Research Plus $5 Starter Pack',
    cents: 500,
    micros: 5_000_000n,
  },
  pack_10: {
    packId: 'pack_10',
    label: 'Research Plus $10 Pack (Recommended)',
    cents: 1000,
    micros: 10_000_000n,
  },
  pack_25: {
    packId: 'pack_25',
    label: 'Research Plus $25 Analyst Pack',
    cents: 2500,
    micros: 25_000_000n,
  },
  pack_50: {
    packId: 'pack_50',
    label: 'Research Plus $50 Firm Pack',
    cents: 5000,
    micros: 50_000_000n,
  },
} as const;

export const SOFTWARE_PLAN_PRICING = {
  cloud: { planTier: 'cloud', label: 'Workspace Cloud ($12/mo)', monthlyCents: 1200 },
  cloud_pro: { planTier: 'cloud_pro', label: 'Workspace Cloud Pro ($24/mo)', monthlyCents: 2400 },
  desktop_license: {
    planTier: 'desktop_license',
    label: 'Workspace Desktop License ($49 one-time, 1yr updates)',
    oneTimeCents: 4900,
  },
} as const;

function getStripeClient(): Stripe | null {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key) {
    return null;
  }
  return new Stripe(key);
}

/**
 * Rakazo-style Pull-Based Stripe Customer Sync:
 * Webhook events only signal which `stripeCustomerId` changed; we re-read canonical subscription
 * state directly from Stripe so out-of-order webhook deliveries never corrupt `planTier`.
 * Canceling a subscription NEVER deletes or locks read/export access to existing Projects or Canvases!
 */
export async function syncStripeCustomerSubscription(
  stripe: Stripe,
  stripeCustomerId: string,
): Promise<void> {
  const prisma = getWorkspacePrisma();
  const account = await prisma.workspaceBillingAccount.findUnique({
    where: { stripeCustomerId },
  });
  if (!account) {
    return;
  }

  const subs = await stripe.subscriptions.list({
    customer: stripeCustomerId,
    status: 'all',
    limit: 5,
  });

  const activeSub = subs.data.find(
    (s) => s.status === 'active' || s.status === 'trialing' || s.status === 'past_due',
  );

  if (!activeSub) {
    // Subscription ended: downgrade software tier to `free` while preserving 100% read/export access
    // and keeping any remaining prepaid `ResearchPlusWallet` balance intact!
    await prisma.workspaceBillingAccount.update({
      where: { id: account.id },
      data: {
        planTier: account.desktopLicenseKey ? 'desktop_license' : 'free',
        subscriptionStatus: subs.data[0]?.status ?? 'canceled',
        cancelAtPeriodEnd: false,
      },
    });
    return;
  }

  const tierMeta = activeSub.metadata?.planTier;
  const resolvedTier = tierMeta === 'cloud_pro' ? 'cloud_pro' : 'cloud';
  const periodEndEpoch = (activeSub as unknown as { current_period_end?: number })
    .current_period_end;

  await prisma.workspaceBillingAccount.update({
    where: { id: account.id },
    data: {
      stripeSubscriptionId: activeSub.id,
      planTier: resolvedTier,
      subscriptionStatus: activeSub.status,
      cancelAtPeriodEnd: Boolean(activeSub.cancel_at_period_end),
      ...(typeof periodEndEpoch === 'number'
        ? { currentPeriodEnd: new Date(periodEndEpoch * 1000) }
        : {}),
    },
  });
}

export function mountBillingRoutes(router: Router, deps: LibreChatBridgeDeps): void {
  // Register raw-body webhook handler (mounted BEFORE express.json() in api/server/index.js!)
  registerStripeWebhookDelegate(async (req: Request, res: Response) => {
    const stripe = getStripeClient();
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
    if (!stripe || !webhookSecret) {
      res.status(503).json({ error: 'Stripe webhook secret is not configured' });
      return;
    }

    const sig = req.headers['stripe-signature'];
    if (typeof sig !== 'string') {
      res.status(400).json({ error: 'Missing stripe-signature header' });
      return;
    }

    let event: Stripe.Event;
    try {
      event = stripe.webhooks.constructEvent(req.body as Buffer, sig, webhookSecret);
    } catch (err) {
      res.status(400).json({
        error: `Invalid Stripe webhook signature: ${err instanceof Error ? err.message : 'unknown'}`,
      });
      return;
    }

    try {
      const prisma = getWorkspacePrisma();

      if (event.type === 'checkout.session.completed') {
        const session = event.data.object as Stripe.Checkout.Session;
        const userId = session.metadata?.userId;
        const purchaseKind = session.metadata?.purchaseKind;

        if (userId && purchaseKind === 'research_plus_pack') {
          const packId = session.metadata?.packId as
            | keyof typeof RESEARCH_PLUS_PREPAID_PACKS
            | undefined;
          const pack = packId ? RESEARCH_PLUS_PREPAID_PACKS[packId] : undefined;
          if (pack && session.payment_status === 'paid') {
            const paymentIntentId =
              typeof session.payment_intent === 'string'
                ? session.payment_intent
                : (session.payment_intent?.id ?? null);
            await creditWalletFromPrepaidPack(prisma, {
              userId,
              amountMicros: pack.micros,
              paymentIntentId,
              checkoutSessionId: session.id,
              description: pack.label,
            });
          }
        } else if (
          userId &&
          purchaseKind === 'desktop_license' &&
          session.payment_status === 'paid'
        ) {
          await ensureBillingAccountAndWallet(prisma, { userId });
          await prisma.workspaceBillingAccount.update({
            where: { userId },
            data: {
              planTier: 'desktop_license',
              desktopLicenseKey: `WSDL-${crypto.randomBytes(12).toString('hex').toUpperCase()}`,
              desktopUpdatesValidUntil: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
            },
          });
        }

        const customerId =
          typeof session.customer === 'string' ? session.customer : session.customer?.id;
        if (customerId) {
          await syncStripeCustomerSubscription(stripe, customerId);
        }
      } else if (
        event.type === 'customer.subscription.created' ||
        event.type === 'customer.subscription.updated' ||
        event.type === 'customer.subscription.deleted' ||
        event.type === 'invoice.paid' ||
        event.type === 'invoice.payment_failed'
      ) {
        const obj = event.data.object as { customer?: string | { id?: string } | null };
        const customerId =
          typeof obj.customer === 'string' ? obj.customer : (obj.customer?.id ?? null);
        if (customerId) {
          await syncStripeCustomerSubscription(stripe, customerId);
        }
      }

      res.status(200).json({ received: true });
    } catch (err) {
      deps.logger?.error?.('[workspace] Stripe webhook processing failed:', err);
      res.status(500).json({ error: 'Webhook processing failed' });
    }
  });

  // Checkout session creation for Cloud ($12/mo), Cloud Pro ($24/mo), Research Plus Packs ($5/$10/$25/$50), and Desktop ($49)
  router.post('/billing/checkout', async (req: AuthenticatedWorkspaceRequest, res: Response) => {
    const schema = z.object({
      kind: z.enum(['subscription', 'research_plus_pack', 'desktop_license']),
      planTier: z.enum(['cloud', 'cloud_pro']).optional(),
      packId: z.enum(['pack_5', 'pack_10', 'pack_25', 'pack_50']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid checkout payload' });
      return;
    }

    try {
      const prisma = getWorkspacePrisma();
      const userId = req.workspaceUser!.id;
      await ensureBillingAccountAndWallet(prisma, {
        userId,
        emailVerified: req.workspaceUser!.emailVerified,
      });

      const stripe = getStripeClient();
      const webOrigin = process.env.DOMAIN_CLIENT?.trim() || 'http://localhost:3080';

      if (!stripe) {
        // Explicit dev/self-host notice when STRIPE_SECRET_KEY is unset (never silently fake live billing)
        res.status(200).json({
          checkoutUrl: null,
          simulated: true,
          message:
            'Stripe checkout is ready — set STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET in .env to open hosted Stripe Checkout.',
        });
        return;
      }

      let account = await prisma.workspaceBillingAccount.findUniqueOrThrow({ where: { userId } });
      let customerId = account.stripeCustomerId;
      if (!customerId) {
        const userSummary = await deps.getUserSummary?.(userId);
        const createdCustomer = await stripe.customers.create({
          ...(userSummary?.email ? { email: userSummary.email } : {}),
          metadata: { userId },
        });
        customerId = createdCustomer.id;
        account = await prisma.workspaceBillingAccount.update({
          where: { id: account.id },
          data: { stripeCustomerId: customerId },
        });
      }

      if (parsed.data.kind === 'research_plus_pack') {
        const pack = RESEARCH_PLUS_PREPAID_PACKS[parsed.data.packId ?? 'pack_10'];
        const session = await stripe.checkout.sessions.create({
          mode: 'payment',
          customer: customerId,
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: 'usd',
                unit_amount: pack.cents,
                product_data: {
                  name: pack.label,
                  description: 'Prepaid managed Parallel Search, Extract & Cloud Browser credits',
                },
              },
            },
          ],
          metadata: {
            userId,
            purchaseKind: 'research_plus_pack',
            packId: pack.packId,
          },
          success_url: `${webOrigin}/c/new?billing=pack_success`,
          cancel_url: `${webOrigin}/c/new?billing=cancelled`,
        });
        res.status(200).json({ checkoutUrl: session.url });
        return;
      }

      if (parsed.data.kind === 'desktop_license') {
        const desktop = SOFTWARE_PLAN_PRICING.desktop_license;
        const session = await stripe.checkout.sessions.create({
          mode: 'payment',
          customer: customerId,
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: 'usd',
                unit_amount: desktop.oneTimeCents,
                product_data: {
                  name: desktop.label,
                },
              },
            },
          ],
          metadata: {
            userId,
            purchaseKind: 'desktop_license',
          },
          success_url: `${webOrigin}/c/new?billing=desktop_success`,
          cancel_url: `${webOrigin}/c/new?billing=cancelled`,
        });
        res.status(200).json({ checkoutUrl: session.url });
        return;
      }

      const tier = SOFTWARE_PLAN_PRICING[parsed.data.planTier ?? 'cloud'];
      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer: customerId,
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: 'usd',
              recurring: { interval: 'month' },
              unit_amount: tier.monthlyCents,
              product_data: {
                name: tier.label,
                description:
                  'Branch + Canvas Research Workspace with $0 Standard SearXNG/DuckDuckGo Search included',
              },
            },
          },
        ],
        subscription_data: {
          metadata: {
            userId,
            planTier: tier.planTier,
          },
        },
        metadata: {
          userId,
          purchaseKind: 'subscription',
          planTier: tier.planTier,
        },
        success_url: `${webOrigin}/c/new?billing=sub_success`,
        cancel_url: `${webOrigin}/c/new?billing=cancelled`,
      });

      res.status(200).json({ checkoutUrl: session.url });
    } catch (error) {
      deps.logger?.error?.('[workspace] POST /billing/checkout error:', error);
      res.status(500).json({ error: 'Failed to create Stripe checkout session' });
    }
  });
}
