import type { BillingRoute } from './types.js';

export type CreditHoldStatus = 'held' | 'unknown_pending' | 'reconciling' | 'settled' | 'refunded';

export interface CreditHoldState {
  operationKey: string;
  billingRoute: BillingRoute;
  heldMicros: bigint;
  supplierCostMicros: bigint | null;
  customerChargeMicros: bigint | null;
  settledMicros: bigint | null;
  providerRequestId: string | null;
  status: CreditHoldStatus;
}

export type CreditHoldTransitionResult =
  | { ok: true; state: CreditHoldState }
  | { ok: false; reason: 'already_finalized' | 'invalid_transition' | 'silent_spend_blocked' };

function isPrepaidWalletRoute(route: BillingRoute): boolean {
  return route === 'research_plus' || route === 'hosted_credits';
}

export function createCreditHold(input: {
  operationKey: string;
  billingRoute: BillingRoute;
  estimatedMicros: bigint;
}): CreditHoldState {
  const heldMicros = isPrepaidWalletRoute(input.billingRoute) ? input.estimatedMicros : 0n;
  return {
    operationKey: input.operationKey,
    billingRoute: input.billingRoute,
    heldMicros,
    supplierCostMicros: null,
    customerChargeMicros: null,
    settledMicros: null,
    providerRequestId: null,
    status: 'held',
  };
}

export function markHoldUnknownPending(
  state: CreditHoldState,
  providerRequestId?: string | null,
): CreditHoldTransitionResult {
  if (state.status === 'settled' || state.status === 'refunded') {
    return { ok: false, reason: 'already_finalized' };
  }
  return {
    ok: true,
    state: {
      ...state,
      providerRequestId: providerRequestId ?? state.providerRequestId,
      status: 'unknown_pending',
    },
  };
}

export function beginHoldReconciliation(state: CreditHoldState): CreditHoldTransitionResult {
  if (state.status !== 'unknown_pending' && state.status !== 'held') {
    return { ok: false, reason: 'invalid_transition' };
  }
  return {
    ok: true,
    state: {
      ...state,
      status: 'reconciling',
    },
  };
}

export function settleCreditHold(
  state: CreditHoldState,
  input: {
    supplierCostMicros: bigint;
    customerChargeMicros: bigint;
    providerRequestId?: string | null;
  },
): CreditHoldTransitionResult {
  if (state.status === 'settled' || state.status === 'refunded') {
    return { ok: false, reason: 'already_finalized' };
  }
  const settledMicros = isPrepaidWalletRoute(state.billingRoute) ? input.customerChargeMicros : 0n;
  return {
    ok: true,
    state: {
      ...state,
      supplierCostMicros: input.supplierCostMicros,
      customerChargeMicros: input.customerChargeMicros,
      settledMicros,
      providerRequestId: input.providerRequestId ?? state.providerRequestId,
      status: 'settled',
    },
  };
}

export function refundCreditHold(state: CreditHoldState): CreditHoldTransitionResult {
  if (state.status === 'settled' || state.status === 'refunded') {
    return { ok: false, reason: 'already_finalized' };
  }
  return {
    ok: true,
    state: {
      ...state,
      supplierCostMicros: 0n,
      customerChargeMicros: 0n,
      settledMicros: 0n,
      status: 'refunded',
    },
  };
}

/**
 * Enforces no-silent-spend policy: a free/local/subscription route must never
 * silently switch to paid `research_plus`, `hosted_credits`, or `byok` without explicit approval.
 */
export function evaluateRouteFallbackPolicy(input: {
  requestedRoute: BillingRoute;
  candidateFallbackRoute: BillingRoute;
  userExplicitlyApprovedFallback: boolean;
}): { allowed: boolean; requiresUserPause: boolean; reason: string } {
  if (input.requestedRoute === input.candidateFallbackRoute) {
    return { allowed: true, requiresUserPause: false, reason: 'same_route' };
  }
  const fromFreeRoute =
    input.requestedRoute === 'standard_free' ||
    input.requestedRoute === 'local' ||
    input.requestedRoute === 'subscription';
  const toBillableRoute =
    input.candidateFallbackRoute === 'research_plus' ||
    input.candidateFallbackRoute === 'hosted_credits' ||
    input.candidateFallbackRoute === 'byok';

  if (fromFreeRoute && toBillableRoute && !input.userExplicitlyApprovedFallback) {
    return {
      allowed: false,
      requiresUserPause: true,
      reason:
        'Standard $0 or local route unavailable; paused to prevent silent Research Plus or BYOK spend.',
    };
  }
  return {
    allowed: input.userExplicitlyApprovedFallback,
    requiresUserPause: !input.userExplicitlyApprovedFallback,
    reason: input.userExplicitlyApprovedFallback ? 'user_approved_switch' : 'approval_required',
  };
}
