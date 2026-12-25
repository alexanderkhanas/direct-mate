import { addMonth, nextBillingState, paidPlanActive, paidUntilAfter } from './billing-state';

const at = (iso: string) => new Date(iso);
const charge = (iso: string, status = 'success') => ({ status, amount: 469900, currency: 980, chargedAt: at(iso) });

describe('addMonth', () => {
  it('keeps the day, and stays inside a shorter month', () => {
    expect(addMonth(at('2027-01-24T12:00:00Z'))).toEqual(at('2027-02-24T12:00:00Z'));
    expect(addMonth(at('2027-01-31T12:00:00Z'))).toEqual(at('2027-02-28T12:00:00Z'));
    expect(addMonth(at('2026-12-31T12:00:00Z'))).toEqual(at('2027-01-31T12:00:00Z'));
  });
});

describe('paidUntilAfter', () => {
  it("takes Mono's next charge date, unless it isn't about a month on", () => {
    const paid = charge('2027-01-24T12:00:00Z');
    expect(paidUntilAfter(paid, at('2027-02-24T12:01:00Z'))).toEqual(at('2027-02-24T12:01:00Z'));
    expect(paidUntilAfter(paid, null)).toEqual(at('2027-02-24T12:00:00Z'));
    // Read before Mono moved the date on.
    expect(paidUntilAfter(paid, at('2027-01-24T12:01:00Z'))).toEqual(at('2027-02-24T12:00:00Z'));
  });
});

describe('nextBillingState', () => {
  const until = at('2027-02-24T12:00:00Z');
  const mono = (status: string, payments = [charge('2027-01-24T12:00:00Z')]) => ({ status, nextChargeAt: until, payments });

  it('waits on an unpaid checkout and expires a removed one', () => {
    const pending = { status: 'pending' as const, paidUntil: null };
    expect(nextBillingState(at('2027-01-24T12:00:00Z'), pending, mono('pending', []), null)).toEqual(pending);
    expect(nextBillingState(at('2027-01-24T12:00:00Z'), pending, mono('removed', []), null).status).toBe('expired');
  });

  it('is past due on a failed renewal at once, and without one a day after it was due', () => {
    const active = { status: 'active' as const, paidUntil: until };
    const failed = mono('active', [charge('2027-01-24T12:00:00Z'), charge('2027-02-24T12:00:00Z', 'failure')]);
    expect(nextBillingState(at('2027-02-24T12:05:00Z'), active, failed, null)).toEqual({ status: 'past_due', paidUntil: until });
    expect(nextBillingState(at('2027-02-24T13:00:00Z'), active, mono('active'), null).status).toBe('active');
    expect(nextBillingState(at('2027-02-25T13:00:00Z'), active, mono('active'), null).status).toBe('past_due');
  });

  it('keeps the paid month when Mono says it was cancelled, and never revives one we cancelled', () => {
    const active = { status: 'active' as const, paidUntil: until };
    expect(nextBillingState(at('2027-02-01T12:00:00Z'), active, mono('removed'), null)).toEqual({ status: 'cancelled', paidUntil: until });
    const cancelled = { status: 'cancelled' as const, paidUntil: until };
    expect(nextBillingState(at('2027-02-01T12:00:00Z'), cancelled, mono('active'), null)).toEqual(cancelled);
  });
});

describe('paidPlanActive', () => {
  const end = at('2027-02-24T12:00:00Z');
  it('gives an unpaid renewal three days, and a cancelled plan its paid month only', () => {
    expect(paidPlanActive('past_due', end, at('2027-02-27T11:00:00Z'))).toBe(true);
    expect(paidPlanActive('past_due', end, at('2027-02-27T13:00:00Z'))).toBe(false);
    // Mono never answered again: not active forever.
    expect(paidPlanActive('active', end, at('2027-02-28T12:00:00Z'))).toBe(false);
    expect(paidPlanActive('cancelled', end, at('2027-02-24T11:00:00Z'))).toBe(true);
    expect(paidPlanActive('cancelled', end, at('2027-02-24T13:00:00Z'))).toBe(false);
  });

  it('runs a plan set by hand, with no end, until it is changed', () => {
    expect(paidPlanActive('active', null, end)).toBe(true);
    expect(paidPlanActive('cancelled', null, end)).toBe(false);
    expect(paidPlanActive('expired', null, end)).toBe(false);
  });
});
