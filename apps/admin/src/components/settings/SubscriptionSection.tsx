import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Check, CheckCircle, Crown, Loader2 } from '../icons';
import { api } from '../../lib/api';
import { useAgentProfile } from '../../lib/agentProfile';
import { cn } from '../../lib/cn';
import { usePlural } from '../../lib/plural';
import { useT } from '../../i18n';
import { apiErrorCode } from '../auth/TwoFactor';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';

interface PlanData {
  plan: { planType: string; status: string; currentPeriodEnd: string | null } | null;
  usage: { used: number; limit: number | null; percentUsed: number | null };
  planConfig: { displayName: string } | null;
  trialDaysRemaining: number | null;
  trialStarted: boolean;
  active: boolean;
}

interface PlanOffer {
  planType: string;
  displayName: string;
  /** Kopiyky. */
  price: number;
  conversationLimit: number | null;
  igAccountsLimit: number;
  productsLimit: number | null;
}

interface Billing {
  available: boolean;
  /** What Mono charges now; null on a trial, after cancelling, or for a plan we set by hand. */
  subscription: { planType: string; amount: number; status: string; paidUntil: string | null } | null;
  payments: Array<{ amount: number; status: 'paid' | 'failed' | 'refunded'; chargedAt: string; planType: string }>;
}

/** The plan being paid for, kept while the owner is on Mono's page: what to wait for when they are back. */
const EXPECTED_PLAN = 'checkoutPlan';
/** Mono takes up to half a minute to call a payment successful. */
const CHECK_EVERY_MS = 2_000;
const CHECKS = 45;
/** The API's grace after a month that wasn't paid for (`GRACE_DAYS`). */
const GRACE_MS = 3 * 24 * 60 * 60 * 1000;

const KNOWN_ERRORS = ['mono_failed', 'already_on_plan', 'not_owner', 'impersonating', 'payments_unavailable'];

/** Settings → Підписка: the store's plan, paying for one through Mono, cancelling, and the payments so far. */
export function SubscriptionSection() {
  const { t, lang } = useT();
  const plural = usePlural();
  const qc = useQueryClient();
  const isShop = useAgentProfile() === 'shop';
  const locale = lang === 'uk' ? 'uk-UA' : 'en-GB';
  // Without Ukrainian's « р.» at the end: these dates close sentences.
  const date = (value: string | number) =>
    new Date(value).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' }).replace(/\sр\.$/, '');
  const money = (kopiyky: number) => `${(kopiyky / 100).toLocaleString(locale)} ${lang === 'uk' ? 'грн' : 'UAH'}`;

  const { data } = useQuery<PlanData>({ queryKey: ['subscription-plan'], queryFn: () => api.get('/subscriptions/plan').then((r) => r.data) });
  const { data: offers } = useQuery<PlanOffer[]>({ queryKey: ['available-plans'], queryFn: () => api.get('/subscriptions/plans').then((r) => r.data) });
  const { data: billing } = useQuery<Billing>({ queryKey: ['billing'], queryFn: () => api.get('/subscriptions/billing').then((r) => r.data) });

  const payment = usePaymentCheck();
  const [changingTo, setChangingTo] = useState<PlanOffer | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const checkout = useMutation({
    mutationFn: (planType: string) => api.post('/subscriptions/upgrade', { planType }).then((r) => r.data as { pageUrl: string }),
    onSuccess: ({ pageUrl }, planType) => {
      sessionStorage.setItem(EXPECTED_PLAN, planType);
      window.location.href = pageUrl;
    },
  });
  const cancel = useMutation({
    mutationFn: () => api.post('/subscriptions/cancel'),
    onSuccess: () => {
      setCancelling(false);
      void qc.invalidateQueries({ queryKey: ['subscription-plan'] });
      void qc.invalidateQueries({ queryKey: ['billing'] });
    },
  });

  const plan = data?.plan;
  const onTrial = plan?.planType === 'trial';
  const charged = billing?.subscription ?? null;
  const planName = onTrial ? t('billing.trial') : (data?.planConfig?.displayName ?? plan?.planType ?? '');
  const periodEnd = plan?.currentPeriodEnd ?? null;
  const problem = (error: unknown) => {
    const code = apiErrorCode(error);
    return t(`billing.error.${code && KNOWN_ERRORS.includes(code) ? code : 'other'}`);
  };

  const choose = (offer: PlanOffer) => {
    checkout.reset();
    // A paid month is about to be replaced: say what it costs before leaving for the payment page.
    if (!onTrial && data?.active && (charged?.status === 'active' || plan?.status === 'cancelled')) setChangingTo(offer);
    else checkout.mutate(offer.planType);
  };

  return (
    <div id="subscription">
      <Card>
        <div className="mb-4 flex items-center gap-2">
          <Crown className="h-4 w-4 text-amber-500" />
          <h2 className="text-sm font-semibold text-gray-900">{t('billing.title')}</h2>
          {plan && (
            <span className={cn('ml-auto rounded-full px-2 py-0.5 text-xs font-medium', statusTone(plan.status, onTrial))}>
              {onTrial ? t(plan.status === 'active' ? 'billing.trial' : 'billing.trial_ended') : `${planName} · ${t(`billing.status.${plan.status}`)}`}
            </span>
          )}
        </div>

        {payment.state === 'checking' && (
          <Notice tone="gray">
            <Loader2 className="h-4 w-4 flex-none animate-spin" /> {t('billing.checking')}
          </Notice>
        )}
        {payment.state === 'paid' && (
          <Notice tone="green">
            <CheckCircle className="h-4 w-4 flex-none" /> {t('billing.paid', { plan: planName })}
          </Notice>
        )}
        {payment.state === 'not_seen' && (
          <Notice tone="amber">
            <span className="flex-1">{t('billing.not_seen')}</span>
            <button type="button" onClick={payment.again} className="flex-none font-medium underline underline-offset-2">
              {t('billing.check_again')}
            </button>
          </Notice>
        )}

        {onTrial && data && !data.trialStarted && <Notice tone="gray">{t('billing.trial_not_started')}</Notice>}
        {onTrial && data?.trialStarted && (
          <Notice tone={!data.active || (data.trialDaysRemaining ?? 0) <= 3 ? 'red' : 'amber'}>
            <span>
              <b className="font-medium">
                {data.active
                  ? t('billing.trial_left', { days: plural(data.trialDaysRemaining ?? 0, 'billing.days') })
                  : t('billing.trial_ended')}
              </b>
              <br />
              {t('billing.trial_hint')}
            </span>
          </Notice>
        )}

        {data?.usage.limit ? (
          <div className="mb-4">
            <div className="mb-1 flex justify-between text-xs text-gray-500">
              <span>{t(onTrial ? 'billing.used_trial' : 'billing.used')}</span>
              <span className="tabular-nums">
                {data.usage.used} / {data.usage.limit}
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-gray-100">
              <div
                className={cn(
                  'h-full rounded-full transition-all',
                  (data.usage.percentUsed ?? 0) > 100 ? 'bg-red-500' : (data.usage.percentUsed ?? 0) > 80 ? 'bg-amber-500' : 'bg-emerald-500',
                )}
                style={{ width: `${Math.min(data.usage.percentUsed ?? 0, 100)}%` }}
              />
            </div>
          </div>
        ) : null}

        {plan?.status === 'active' && charged?.paidUntil && (
          <p className="mb-4 text-sm text-gray-600">
            {t('billing.next_charge', { date: date(charged.paidUntil), amount: money(charged.amount) })}
          </p>
        )}
        {!onTrial && plan?.status === 'past_due' && periodEnd && (
          <Notice tone="red">
            <AlertCircle className="h-4 w-4 flex-none" />
            {data?.active ? t('billing.past_due', { date: date(new Date(periodEnd).getTime() + GRACE_MS) }) : t('billing.past_due_ended')}
          </Notice>
        )}
        {!onTrial && plan?.status === 'cancelled' && (
          <Notice tone={data?.active ? 'amber' : 'red'}>
            {data?.active && periodEnd ? t('billing.cancelled_until', { date: date(periodEnd) }) : t('billing.cancelled_ended')}
          </Notice>
        )}

        {offers && offers.length > 0 && (
          <div className="mb-4 space-y-2">
            <p className="text-xs font-medium text-gray-600">{t(charged ? 'billing.change' : 'billing.choose')}</p>
            <div className="grid gap-2 sm:grid-cols-3">
              {offers.map((offer) => {
                const current = charged?.status === 'active' && charged.planType === offer.planType;
                return (
                  <div
                    key={offer.planType}
                    className={cn('flex flex-col rounded-lg border p-3', current ? 'border-emerald-300 bg-emerald-50' : 'border-gray-200')}
                  >
                    <p className="text-sm font-semibold text-gray-900">{offer.displayName}</p>
                    <p className="mt-1 text-lg font-bold tabular-nums text-gray-900">{money(offer.price)}</p>
                    <p className="text-xs text-gray-500">{t('billing.per_month')}</p>
                    <ul className="mb-3 mt-2 flex-1 space-y-0.5 text-xs text-gray-600">
                      <li>{offer.conversationLimit ? plural(offer.conversationLimit, 'billing.conversations') : t('billing.unlimited')}</li>
                      <li>{plural(offer.igAccountsLimit, 'billing.accounts')}</li>
                      {isShop && <li>{offer.productsLimit ? plural(offer.productsLimit, 'billing.products') : t('billing.products_unlimited')}</li>}
                    </ul>
                    {current ? (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                        <Check className="h-3.5 w-3.5" /> {t('billing.current')}
                      </span>
                    ) : (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => choose(offer)}
                        loading={checkout.isPending && checkout.variables === offer.planType}
                        disabled={!billing?.available || checkout.isPending || payment.state === 'checking'}
                      >
                        {t('billing.pay')}
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
            {changingTo && (
              <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
                <p className="text-sm text-amber-900">
                  {t('billing.confirm_change', { amount: money(changingTo.price), plan: changingTo.displayName })}
                </p>
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => checkout.mutate(changingTo.planType)} loading={checkout.isPending}>
                    {t('billing.to_payment')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setChangingTo(null)} disabled={checkout.isPending}>
                    {t('billing.keep_plan')}
                  </Button>
                </div>
              </div>
            )}
            {checkout.isError && <p className="text-xs text-red-600">{problem(checkout.error)}</p>}
            <p className="text-xs text-gray-500">{t(billing && !billing.available ? 'billing.unavailable' : 'billing.month_starts')}</p>
          </div>
        )}

        {billing && billing.payments.length > 0 && (
          <div className="mb-4">
            <p className="mb-1 text-xs font-medium text-gray-600">{t('billing.history')}</p>
            <ul className="divide-y divide-gray-100 text-sm">
              {billing.payments.map((p) => (
                <li key={p.chargedAt} className="flex items-center gap-3 py-1.5">
                  <span className="flex-1 text-gray-600">{date(p.chargedAt)}</span>
                  <span className={cn('text-xs', p.status === 'failed' ? 'text-red-600' : 'text-gray-500')}>{t(`billing.payment.${p.status}`)}</span>
                  <span className="tabular-nums text-gray-900">{money(p.amount)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {charged &&
          (cancelling ? (
            <div className="space-y-3 rounded-lg border border-gray-200 bg-gray-50 p-3">
              <p className="text-sm text-gray-700">
                {t('billing.cancel_confirm', { date: charged.paidUntil ? date(charged.paidUntil) : '' })}
              </p>
              <div className="flex gap-2">
                <Button size="sm" variant="danger" onClick={() => cancel.mutate()} loading={cancel.isPending}>
                  {t('billing.cancel_yes')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setCancelling(false)} disabled={cancel.isPending}>
                  {t('billing.keep')}
                </Button>
              </div>
              {cancel.isError && <p className="text-xs text-red-600">{problem(cancel.error)}</p>}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                cancel.reset();
                setCancelling(true);
              }}
              className="text-xs text-gray-500 transition-colors hover:text-red-600"
            >
              {t('billing.cancel')}
            </button>
          ))}
      </Card>
    </div>
  );
}

/**
 * Mono sends the owner back to /settings?subscription=success whatever happened there, so the payment is looked for: the
 * API asks Mono every 2 seconds for a minute and a half. A payment that shows up later turns the plan on by itself.
 */
function usePaymentCheck() {
  const qc = useQueryClient();
  const [state, setState] = useState<'idle' | 'checking' | 'paid' | 'not_seen'>('idle');
  const timer = useRef<number>();

  const check = (left: number) => {
    setState('checking');
    void api
      .post('/subscriptions/refresh')
      .then((r) => r.data as PlanData, () => null)
      .then((data) => {
        const expected = sessionStorage.getItem(EXPECTED_PLAN);
        const plan = data?.plan;
        if (plan && plan.status === 'active' && plan.planType !== 'trial' && (!expected || plan.planType === expected)) {
          sessionStorage.removeItem(EXPECTED_PLAN);
          void qc.invalidateQueries({ queryKey: ['subscription-plan'] });
          void qc.invalidateQueries({ queryKey: ['billing'] });
          setState('paid');
        } else if (left <= 1) setState('not_seen');
        else timer.current = window.setTimeout(() => check(left - 1), CHECK_EVERY_MS);
      });
  };

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('subscription') === 'success') {
      window.history.replaceState({}, '', window.location.pathname + '#subscription');
      check(CHECKS);
    }
    return () => window.clearTimeout(timer.current);
    // Once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { state, again: () => check(CHECKS) };
}

const TONES = {
  gray: 'bg-gray-50 text-gray-600',
  green: 'bg-emerald-50 text-emerald-700',
  amber: 'bg-amber-50 text-amber-800',
  red: 'bg-red-50 text-red-700',
};

function Notice({ tone, children }: { tone: keyof typeof TONES; children: React.ReactNode }) {
  return <div className={cn('mb-4 flex items-start gap-2 rounded-lg px-3 py-2 text-sm', TONES[tone])}>{children}</div>;
}

function statusTone(status: string, onTrial: boolean): string {
  if (status === 'past_due') return TONES.red;
  if (status !== 'active') return 'bg-gray-100 text-gray-500';
  return onTrial ? TONES.amber : TONES.green;
}
