import type { BillingStatus } from './entities/billing-subscription.entity';
import type { MonoPayment, MonoSubscription } from './mono-payment.service';

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long the agent keeps working after a month that wasn't paid for. */
export const GRACE_DAYS = 3;
/** A renewal not seen this long after it was due counts as failed, even if Mono hasn't said so. */
const LATE_DAYS = 1;

export type PaymentState = 'paid' | 'failed' | 'refunded' | 'waiting';

export function paymentState(status: string): PaymentState {
  if (status === 'success') return 'paid';
  if (status === 'failure' || status === 'expired') return 'failed';
  if (status === 'reversed') return 'refunded';
  return 'waiting';
}

/** One calendar month on, kept inside the month: 31 January → 28 February. */
export function addMonth(date: Date): Date {
  const next = new Date(date);
  next.setUTCMonth(next.getUTCMonth() + 1);
  if (next.getUTCDate() !== date.getUTCDate()) next.setUTCDate(0);
  return next;
}

/** Until when a charge pays: Mono's next charge date when it is about a month on, else a calendar month. */
export function paidUntilAfter(payment: MonoPayment, nextChargeAt: Date | null): Date {
  const days = nextChargeAt ? (nextChargeAt.getTime() - payment.chargedAt.getTime()) / DAY_MS : 0;
  return nextChargeAt && days > 20 && days < 40 ? nextChargeAt : addMonth(payment.chargedAt);
}

export interface BillingState {
  status: BillingStatus;
  paidUntil: Date | null;
}

/**
 * Where a subscription stands, from what we had and what Mono says now. `newlyPaid`: the latest charge that we see
 * paid for the first time, or null. A subscription we cancelled stays cancelled: Mono's answer may be older than that.
 */
export function nextBillingState(
  now: Date,
  current: BillingState,
  mono: MonoSubscription,
  newlyPaid: MonoPayment | null,
): BillingState {
  const until = newlyPaid ? paidUntilAfter(newlyPaid, mono.nextChargeAt) : null;
  const paidUntil = until && (!current.paidUntil || until > current.paidUntil) ? until : current.paidUntil;
  if (current.status === 'cancelled') return { status: 'cancelled', paidUntil };

  const running = mono.status === 'active' || mono.status === 'pending';
  if (!paidUntil) return { status: running ? 'pending' : 'expired', paidUntil };
  if (!running) return { status: 'cancelled', paidUntil };

  const last = [...mono.payments].sort((a, b) => b.chargedAt.getTime() - a.chargedAt.getTime())[0];
  const failed = last !== undefined && paymentState(last.status) === 'failed';
  const late = now.getTime() > paidUntil.getTime() + LATE_DAYS * DAY_MS;
  return { status: failed || late ? 'past_due' : 'active', paidUntil };
}

/** Whether a paid plan still covers the agent's work. No end date: set by hand by a superadmin, runs until changed. */
export function paidPlanActive(status: string, periodEnd: Date | null, now: Date): boolean {
  if (status === 'active' && !periodEnd) return true;
  if (!periodEnd) return false;
  if (status === 'active' || status === 'past_due') return now.getTime() < periodEnd.getTime() + GRACE_DAYS * DAY_MS;
  return status === 'cancelled' && now < periodEnd;
}
