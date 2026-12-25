import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { DataSource, EntityManager } from 'typeorm';
import { returnedRows } from '../../common/db';
import { TelegramService } from '../notifications/telegram.service';
import { GRACE_DAYS, nextBillingState, paymentState } from './billing-state';
import { PLATFORM_TEXT, STORE_TEXT } from './billing-text';
import { BillingPayment } from './entities/billing-payment.entity';
import { BillingSubscription } from './entities/billing-subscription.entity';
import { SubscriptionPlanConfig } from './entities/subscription-plan-config.entity';
import { SubscriptionPlan } from './entities/subscription-plan.entity';
import { MonoPayment, MonoPaymentService, MonoSubscription } from './mono-payment.service';
import { SubscriptionsService } from './subscriptions.service';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** How long the payment page works. */
const CHECKOUT_SECONDS = 60 * 60;
/** A checkout is asked about for this long: Mono may tell us of a payment late. */
const CHECKOUT_WATCH_MS = 25 * HOUR_MS;
/** How far back a subscription's charges are read: the last two months and some. */
const PAYMENTS_WINDOW_MS = 70 * DAY_MS;
/** The page asks every 2 s after a payment (`SubscriptionSection`); shorter than that, or every other ask is skipped. */
const REFRESH_EVERY_MS = 1_500;
const ENDING_NOTICE_MS = 3 * DAY_MS;

const LIVE = ['active', 'past_due'];

const problem = (code: string, message: string) => ({ message, details: { code } });

export interface BillingView {
  /** Whether paying is possible at all (a Mono key is set). */
  available: boolean;
  /** The subscription Mono charges for the store's plan now; null on a trial, after cancelling, or a plan set by hand. */
  subscription: { planType: string; amount: number; status: string; paidUntil: Date | null } | null;
  payments: Array<{ amount: number; status: string; chargedAt: Date; planType: string }>;
}

/** What a sync changed that must be said or done once it is saved. */
interface SyncOutcome {
  row: BillingSubscription;
  paid: MonoPayment[];
  first: boolean;
  superseded: boolean;
  becamePastDue: boolean;
  becameCancelled: boolean;
  owed: BillingSubscription[];
}

/**
 * Stores paying for their plan through Mono's monthly subscriptions.
 *
 * Mono's webhooks only say «look»: what happened is always read from Mono (`sync`), which is also asked hourly about
 * anything due, so a lost webhook changes nothing. `sync` is the only place a payment reaches a store's plan
 * (`subscription_plans`), and running it twice does nothing the second time.
 */
@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);
  private checking = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly mono: MonoPaymentService,
    private readonly subscriptions: SubscriptionsService,
    private readonly telegram: TelegramService,
    private readonly config: ConfigService,
  ) {}

  // ─── The owner ───────────────────────────────────────────────────

  async view(tenantId: string): Promise<BillingView> {
    const manager = this.dataSource.manager;
    const rows = await manager.getRepository(BillingSubscription).find({ where: { tenantId } });
    const plan = await manager.getRepository(SubscriptionPlan).findOne({ where: { tenantId } });
    const payments = await manager
      .getRepository(BillingPayment)
      .find({ where: { tenantId }, order: { chargedAt: 'DESC' }, take: 24 });
    const current = rows.find((row) => LIVE.includes(row.status) && row.monoSubscriptionId === plan?.monoSubscriptionId);
    return {
      available: this.mono.available,
      subscription: current
        ? { planType: current.planType, amount: current.amount, status: current.status, paidUntil: current.paidUntil }
        : null,
      payments: payments
        // A checkout opened and left: nothing was charged.
        .filter((p) => paymentState(p.status) !== 'waiting')
        .map((p) => ({
          amount: p.amount,
          status: paymentState(p.status),
          chargedAt: p.chargedAt,
          planType: rows.find((row) => row.id === p.billingSubscriptionId)?.planType ?? '',
        })),
    };
  }

  /** A payment page for the plan. The store's current plan stays as it is until the payment is seen. */
  async checkout(tenantId: string, planType: string): Promise<{ pageUrl: string }> {
    if (!this.mono.available) throw new ServiceUnavailableException(problem('payments_unavailable', 'Payments are not set up'));
    const manager = this.dataSource.manager;
    const rows = manager.getRepository(BillingSubscription);
    const config = await manager.getRepository(SubscriptionPlanConfig).findOne({ where: { planType, isActive: true } });
    if (!config || config.planType === 'trial' || config.price <= 0) {
      throw new BadRequestException(problem('unknown_plan', `Not a plan on sale: ${planType}`));
    }
    await this.subscriptions.createTrialForTenant(tenantId);

    // An earlier page may just have been paid; one that wasn't is closed, so two can't be paid by mistake.
    for (const row of await rows.find({ where: { tenantId, status: 'pending' } })) {
      const now = await this.sync(row.id).catch(() => row);
      if (now?.status === 'pending') await this.release(now).catch((err: Error) => this.logger.warn(`Closing checkout ${row.id}: ${err.message}`));
    }
    const current = (await this.view(tenantId)).subscription;
    if (current?.planType === planType && current.status === 'active') {
      throw new ConflictException(problem('already_on_plan', 'The store already pays for this plan'));
    }

    const row = await rows.save(
      rows.create({ tenantId, planType, amount: config.price, currency: config.currency, conversationLimit: config.conversationLimit }),
    );
    try {
      const made = await this.mono.createSubscription({
        amount: config.price,
        redirectUrl: `${this.adminUrl()}/settings?subscription=success`,
        webhook: this.webhook(row.id),
        validitySeconds: CHECKOUT_SECONDS,
      });
      await rows.update(row.id, { monoSubscriptionId: made.subscriptionId });
      return { pageUrl: made.pageUrl };
    } catch (err) {
      this.logger.error(`Checkout for ${tenantId} failed: ${(err as Error).message}`);
      await rows.update(row.id, { status: 'expired' });
      throw new BadGatewayException(problem('mono_failed', 'Mono did not open a payment page'));
    }
  }

  /** The owner is back from the payment page and waits: ask Mono now. */
  async refresh(tenantId: string): Promise<void> {
    const rows = await this.dataSource.manager.getRepository(BillingSubscription).find({ where: { tenantId } });
    const recent = rows.filter(
      (row) =>
        (LIVE.includes(row.status) || (row.status === 'pending' && Date.now() - row.createdAt.getTime() < CHECKOUT_WATCH_MS)) &&
        (!row.checkedAt || Date.now() - row.checkedAt.getTime() > REFRESH_EVERY_MS),
    );
    for (const row of recent) {
      await this.sync(row.id).catch((err: Error) => this.logger.warn(`Refreshing ${row.id}: ${err.message}`));
    }
  }

  /** Stops the charges; the agent works to the end of the paid month. Mono first: if it refuses, nothing is cancelled. */
  async cancel(tenantId: string): Promise<void> {
    const manager = this.dataSource.manager;
    const plan = await manager.getRepository(SubscriptionPlan).findOne({ where: { tenantId } });
    const rows = await manager.getRepository(BillingSubscription).find({ where: { tenantId } });
    const row = rows.find((r) => LIVE.includes(r.status) && r.monoSubscriptionId === plan?.monoSubscriptionId);
    if (!plan || !row) throw new ConflictException(problem('nothing_to_cancel', 'No subscription is being charged'));
    try {
      await this.release(row);
    } catch (err) {
      this.logger.error(`Cancelling ${row.monoSubscriptionId} failed: ${(err as Error).message}`);
      throw new BadGatewayException(problem('mono_failed', 'Mono did not cancel the subscription'));
    }
    await manager.getRepository(SubscriptionPlan).update({ tenantId, monoSubscriptionId: row.monoSubscriptionId! }, { status: 'cancelled' });
    this.subscriptions.invalidateCache(tenantId);
    await this.tellUs(PLATFORM_TEXT.cancelled(await this.storeName(tenantId), await this.planName(row.planType), row.paidUntil));
  }

  /** Before a store is deleted: nothing may go on charging its owner. Throws when Mono doesn't confirm it. */
  async closeForDeletion(tenantId: string): Promise<void> {
    const rows = await this.dataSource.manager.getRepository(BillingSubscription).find({ where: { tenantId } });
    for (const row of rows) {
      if (row.status === 'pending') {
        // Should one be paid after all, `sync` finds no store behind it and cancels it.
        await this.release(row).catch((err: Error) => this.logger.warn(`Closing checkout ${row.id}: ${err.message}`));
      } else if (LIVE.includes(row.status)) {
        try {
          await this.release(row);
        } catch (err) {
          this.logger.error(`Cancelling ${row.monoSubscriptionId} before deletion failed: ${(err as Error).message}`);
          throw new BadGatewayException(problem('subscription_not_cancelled', 'Mono did not cancel the subscription'));
        }
      }
    }
  }

  // ─── Mono ────────────────────────────────────────────────────────

  /** A signed webhook: `ref` is our own id, put in the address at checkout. */
  async onWebhook(ref: string | undefined, monoSubscriptionId: string | undefined): Promise<void> {
    const rows = this.dataSource.manager.getRepository(BillingSubscription);
    const row =
      (ref && UUID.test(ref) ? await rows.findOne({ where: { id: ref } }) : null) ??
      (monoSubscriptionId ? await rows.findOne({ where: { monoSubscriptionId } }) : null);
    if (!row) {
      this.logger.warn('A Mono webhook for a subscription we do not have');
      return;
    }
    await this.sync(row.id);
  }

  /** Reads the subscription from Mono and brings ours, and the store's plan, in line with it. */
  async sync(id: string): Promise<BillingSubscription | null> {
    const known = await this.dataSource.manager.getRepository(BillingSubscription).findOne({ where: { id } });
    if (!known?.monoSubscriptionId) return known;
    const from = new Date(Math.max(known.createdAt.getTime() - DAY_MS, Date.now() - PAYMENTS_WINDOW_MS));
    const mono = await this.mono.readSubscription(known.monoSubscriptionId, from);
    const outcome = await this.dataSource.transaction((manager) => this.apply(manager, known, mono));
    if (known.tenantId) this.subscriptions.invalidateCache(known.tenantId);
    await this.afterSync(outcome);
    return outcome.row;
  }

  /** One at a time per store: two subscriptions of one store decide together which of them is its plan. */
  private async apply(manager: EntityManager, known: BillingSubscription, mono: MonoSubscription): Promise<SyncOutcome> {
    if (known.tenantId) await manager.query(`SELECT id FROM subscription_plans WHERE tenant_id = $1 FOR UPDATE`, [known.tenantId]);
    else await manager.query(`SELECT id FROM billing_subscriptions WHERE id = $1 FOR UPDATE`, [known.id]);

    const rows = manager.getRepository(BillingSubscription);
    const plans = manager.getRepository(SubscriptionPlan);
    const row = (await rows.findOne({ where: { id: known.id } }))!;
    const { paid, first } = await this.savePayments(manager, row, mono.payments);
    const now = new Date();
    const next = nextBillingState(now, row, mono, paid[paid.length - 1] ?? null);
    const changed = next.status !== row.status || next.paidUntil?.getTime() !== row.paidUntil?.getTime();
    const outcome: SyncOutcome = {
      row: { ...row, ...next, checkedAt: now },
      paid,
      first,
      superseded: false,
      becamePastDue: next.status === 'past_due' && row.status !== 'past_due',
      becameCancelled: next.status === 'cancelled' && LIVE.includes(row.status),
      owed: [],
    };
    const patch: Partial<BillingSubscription> = {
      ...next,
      checkedAt: now,
      ...(outcome.becameCancelled && { cancelledAt: now, cancelOwedSince: null }),
    };

    const plan = row.tenantId ? await plans.findOne({ where: { tenantId: row.tenantId } }) : null;
    if (!plan) {
      // The store is gone: whoever paid must not be charged again.
      if (paid.length > 0 && next.status !== 'cancelled') {
        patch.cancelOwedSince = now;
        outcome.superseded = true;
        outcome.owed.push(outcome.row);
      }
    } else if (first && !row.cancelOwedSince && next.status !== 'cancelled') {
      await plans.update(plan.id, {
        planType: row.planType,
        conversationLimit: row.conversationLimit,
        status: next.status,
        amount: row.amount,
        currency: row.currency,
        monoSubscriptionId: row.monoSubscriptionId,
        currentPeriodStart: paid[paid.length - 1].chargedAt,
        currentPeriodEnd: next.paidUntil,
      });
      const others = (await rows.find({ where: { tenantId: row.tenantId! } })).filter(
        (other) => other.id !== row.id && (other.status === 'pending' || LIVE.includes(other.status)),
      );
      for (const other of others) {
        await rows.update(other.id, { cancelOwedSince: now });
        outcome.owed.push({ ...other, cancelOwedSince: now });
      }
    } else if (plan.monoSubscriptionId === row.monoSubscriptionId) {
      // Only on a change: what a superadmin set by hand in between stays.
      if (changed) {
        await plans.update(plan.id, {
          status: next.status,
          currentPeriodEnd: next.paidUntil,
          ...(paid.length > 0 && { currentPeriodStart: paid[paid.length - 1].chargedAt }),
        });
      }
    } else if (paid.length > 0) {
      outcome.superseded = true;
    }
    await rows.update(row.id, patch);
    return outcome;
  }

  /** Records the charges Mono lists. `paid`: those first seen paid now, oldest first; `first`: none was paid before. */
  private async savePayments(
    manager: EntityManager,
    row: BillingSubscription,
    payments: MonoPayment[],
  ): Promise<{ paid: MonoPayment[]; first: boolean }> {
    const repo = manager.getRepository(BillingPayment);
    const known = new Map(
      (await repo.find({ where: { billingSubscriptionId: row.id } })).map((p) => [p.chargedAt.getTime(), p]),
    );
    const first = ![...known.values()].some((p) => paymentState(p.status) === 'paid');
    const paid: MonoPayment[] = [];
    for (const payment of [...payments].sort((a, b) => a.chargedAt.getTime() - b.chargedAt.getTime())) {
      const had = known.get(payment.chargedAt.getTime());
      const state = paymentState(payment.status);
      if (!had) {
        await repo.insert({ billingSubscriptionId: row.id, tenantId: row.tenantId, ...payment });
        if (state === 'paid') paid.push(payment);
        continue;
      }
      // An answer older than what we have never takes a payment back; a refund does.
      if (had.status === payment.status || (paymentState(had.status) === 'paid' && state !== 'refunded')) continue;
      if (paymentState(had.status) === 'refunded') continue;
      await repo.update(had.id, { status: payment.status });
      if (state === 'paid') paid.push(payment);
    }
    return { paid, first: first && paid.length > 0 };
  }

  private async afterSync(outcome: SyncOutcome): Promise<void> {
    const { row, paid, first, superseded } = outcome;
    for (const old of outcome.owed) await this.settleOwed(old);
    if (paid.length === 0 && !outcome.becamePastDue && !outcome.becameCancelled) return;

    const store = row.tenantId ? await this.storeName(row.tenantId) : PLATFORM_TEXT.deletedStore;
    const plan = await this.planName(row.planType);
    for (const payment of paid) {
      await this.tellUs(
        superseded
          ? PLATFORM_TEXT.superseded(store, plan, payment.amount)
          : PLATFORM_TEXT.paid(store, plan, payment.amount, first && payment === paid[0]),
      );
    }
    if (outcome.becameCancelled) await this.tellUs(PLATFORM_TEXT.cancelled(store, plan, row.paidUntil));
    if (superseded || !row.tenantId || row.cancelOwedSince) return;
    if (first && row.paidUntil) await this.tellStore(row, 'paid', STORE_TEXT.paid(plan, row.paidUntil));
    if (outcome.becamePastDue && row.paidUntil) {
      await this.tellUs(PLATFORM_TEXT.failed(store, plan, row.amount));
      await this.tellStore(row, `failed:${dayKey(row.paidUntil)}`, STORE_TEXT.failed(graceEnd(row.paidUntil), this.billingUrl()));
    }
  }

  // ─── Stopping charges ────────────────────────────────────────────

  /** Tells Mono to stop: a paid subscription is cancelled, an unpaid checkout removed. Throws when it isn't stopped. */
  private async release(row: BillingSubscription): Promise<void> {
    const unpaid = row.status === 'pending';
    if (row.monoSubscriptionId) {
      try {
        if (unpaid) await this.mono.removeSubscription(row.monoSubscriptionId);
        else await this.mono.cancelSubscription(row.monoSubscriptionId);
      } catch (err) {
        // Refused because it is stopped already (cancelled in the mono app, say) is as good as done.
        const now = await this.mono.readSubscription(row.monoSubscriptionId, new Date(Date.now() - DAY_MS)).catch(() => null);
        if (!now || now.status === 'active' || now.status === 'pending') throw err;
      }
    }
    await this.dataSource.manager.getRepository(BillingSubscription).update(row.id, {
      status: unpaid ? 'expired' : 'cancelled',
      cancelOwedSince: null,
      ...(!unpaid && { cancelledAt: new Date() }),
    });
  }

  private async settleOwed(row: BillingSubscription): Promise<void> {
    try {
      await this.release(row);
    } catch (err) {
      this.logger.error(`Mono still charges ${row.monoSubscriptionId}: ${(err as Error).message}`);
      const today = `owed:${dayKey(new Date())}`;
      if (await this.once(row.id, today)) {
        const store = row.tenantId ? await this.storeName(row.tenantId) : PLATFORM_TEXT.deletedStore;
        await this.tellUs(PLATFORM_TEXT.cancelOwed(store, row.monoSubscriptionId ?? row.id));
      }
    }
  }

  // ─── Hourly ──────────────────────────────────────────────────────

  @Cron('7 * * * *')
  async tick(): Promise<void> {
    if (!this.config.get<boolean>('billing.workerEnabled') || !this.mono.available || this.checking) return;
    this.checking = true;
    try {
      await this.check(new Date());
    } catch (err) {
      this.logger.error(`The hourly check of payments failed: ${(err as Error).message}`);
    } finally {
      this.checking = false;
    }
  }

  /** Asks Mono about every subscription something may have happened to, and says what is due. One failing doesn't stop the rest. */
  async check(now: Date): Promise<void> {
    const rows = this.dataSource.manager.getRepository(BillingSubscription);
    const all = [
      ...(await rows.find({ where: { status: 'pending' } })),
      ...(await rows.find({ where: { status: 'active' } })),
      ...(await rows.find({ where: { status: 'past_due' } })),
      ...(await rows.find({ where: { status: 'cancelled' } })),
    ];
    for (const row of all) {
      try {
        await this.checkOne(row, now);
      } catch (err) {
        this.logger.warn(`Checking ${row.id}: ${(err as Error).message}`);
      }
    }
  }

  private async checkOne(row: BillingSubscription, now: Date): Promise<void> {
    let current = row;
    if (row.cancelOwedSince) {
      // Its last charges first, while it still answers for itself.
      if (row.status !== 'cancelled') current = (await this.sync(row.id)) ?? row;
      if (current.status !== 'cancelled' && current.status !== 'expired') await this.settleOwed(current);
      return;
    }
    if (row.status === 'pending') {
      if (now.getTime() - row.createdAt.getTime() > CHECKOUT_WATCH_MS) {
        const last = await this.sync(row.id);
        if (last?.status === 'pending') {
          await this.dataSource.manager.getRepository(BillingSubscription).update(row.id, { status: 'expired' });
        }
      } else await this.sync(row.id);
      return;
    }
    if (LIVE.includes(row.status)) {
      const due = !row.paidUntil || row.paidUntil.getTime() - now.getTime() < HOUR_MS;
      // Once a day even when nothing is due: it may have been cancelled in the mono app.
      const daily = !row.checkedAt || now.getTime() - row.checkedAt.getTime() > DAY_MS;
      if (due || daily) current = (await this.sync(row.id)) ?? row;
    }
    await this.remind(current, now);
  }

  /** The store hears that the agent is about to stop, and that it stopped, once each. */
  private async remind(row: BillingSubscription, now: Date): Promise<void> {
    if (!row.tenantId || !row.paidUntil) return;
    const plan = await this.dataSource.manager.getRepository(SubscriptionPlan).findOne({ where: { tenantId: row.tenantId } });
    // Another subscription, or a superadmin, has set the plan since.
    if (!plan || plan.monoSubscriptionId !== row.monoSubscriptionId || plan.status !== row.status) return;
    const key = dayKey(row.paidUntil);
    const left = row.paidUntil.getTime() - now.getTime();
    if (row.status === 'past_due' && now >= graceEnd(row.paidUntil)) {
      await this.tellStore(row, `stopped:${key}`, STORE_TEXT.stopped(this.billingUrl()));
    } else if (row.status === 'cancelled' && left <= 0) {
      await this.tellStore(row, `ended:${key}`, STORE_TEXT.ended(this.billingUrl()));
    } else if (row.status === 'cancelled' && left < ENDING_NOTICE_MS) {
      await this.tellStore(row, `ending:${key}`, STORE_TEXT.ending(row.paidUntil, this.billingUrl()));
    }
  }

  // ─── Helpers ─────────────────────────────────────────────────────

  private async tellStore(row: BillingSubscription, key: string, text: string): Promise<void> {
    if (!row.tenantId || !(await this.once(row.id, key))) return;
    await this.telegram.sendToTenant(row.tenantId, text).catch(() => undefined);
  }

  private async tellUs(text: string): Promise<void> {
    await this.telegram.notifyPlatform(text).catch(() => false);
  }

  /** True for the first caller with this key. */
  private async once(id: string, key: string): Promise<boolean> {
    const raw = await this.dataSource.query(
      `UPDATE billing_subscriptions SET notified = array_append(notified, $2)
        WHERE id = $1 AND NOT ($2 = ANY(notified)) RETURNING id`,
      [id, key],
    );
    return returnedRows(raw).length > 0;
  }

  private async storeName(tenantId: string): Promise<string> {
    const [tenant]: Array<{ name: string }> = await this.dataSource.query(`SELECT name FROM tenants WHERE id = $1`, [tenantId]);
    return tenant ? `«${tenant.name}»` : PLATFORM_TEXT.deletedStore;
  }

  private async planName(planType: string): Promise<string> {
    return (await this.subscriptions.getPlanConfig(planType))?.displayName ?? planType;
  }

  private adminUrl(): string {
    return this.config.get<string>('app.adminUrl') ?? 'http://localhost:5173';
  }

  private billingUrl(): string {
    return `${this.adminUrl()}/settings#subscription`;
  }

  /** nginx serves the API under /api on the public host. */
  private webhook(ref: string): { chargeUrl: string; statusUrl: string } | null {
    const base = this.config.get<string>('app.baseUrl') ?? '';
    if (!base.startsWith('https://')) return null;
    const url = (kind: string) => `${base}/api/subscriptions/webhook/${kind}?ref=${ref}`;
    return { chargeUrl: url('charge'), statusUrl: url('status') };
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dayKey = (date: Date): string => date.toISOString().slice(0, 10);
const graceEnd = (paidUntil: Date): Date => new Date(paidUntil.getTime() + GRACE_DAYS * DAY_MS);
