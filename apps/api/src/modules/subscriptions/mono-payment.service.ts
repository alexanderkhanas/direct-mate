import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';

export interface MonoPayment {
  status: string;
  amount: number;
  currency: number;
  chargedAt: Date;
}

/** A subscription as Mono has it now. */
export interface MonoSubscription {
  /** Seen so far: `pending`, `active`, `removed` (never paid, removed). */
  status: string;
  nextChargeAt: Date | null;
  payments: MonoPayment[];
}

export class MonoError extends Error {
  constructor(
    readonly path: string,
    readonly status: number,
    detail: string,
  ) {
    super(`Mono ${path} answered ${status}${detail ? `: ${detail}` : ''}`);
  }
}

const TIMEOUT_MS = 15_000;
/** A signature that doesn't match makes us fetch the key again, but not more often than this. */
const KEY_REFETCH_MS = 5 * 60_000;

/**
 * Mono's acquiring API («plata by mono»): monthly subscriptions, where Mono holds the card and makes the charges.
 * The docs (monobank.ua/api-docs/acquiring) leave the answers' fields out; `npm run mono:probe` shows them.
 */
@Injectable()
export class MonoPaymentService {
  private readonly logger = new Logger(MonoPaymentService.name);
  private readonly baseUrl = 'https://api.monobank.ua/api/merchant';
  private publicKey: { pem: string; fetchedAt: number } | null = null;

  constructor(private readonly config: ConfigService) {}

  /** The live key in production, the test key anywhere else (`configuration.ts`). */
  private get key(): string {
    return this.config.get<string>('mono.apiKey') ?? '';
  }

  /** False without a key: plans are shown, paying isn't possible. */
  get available(): boolean {
    return this.key !== '';
  }

  /** `webhook`: where Mono reports to; it only takes a public https address, so none in development. */
  async createSubscription(params: {
    amount: number;
    redirectUrl: string;
    webhook: { chargeUrl: string; statusUrl: string } | null;
    validitySeconds: number;
  }): Promise<{ subscriptionId: string; pageUrl: string }> {
    const made = (await this.call('POST', '/subscription/create', {
      amount: params.amount,
      ccy: 980,
      interval: '1m',
      redirectUrl: params.redirectUrl,
      ...(params.webhook && { webHookUrls: params.webhook }),
      validity: params.validitySeconds,
    })) as { subscriptionId?: string; pageUrl?: string };
    if (!made?.subscriptionId || !made.pageUrl) throw new Error('Mono made a subscription without an id or a page');
    return { subscriptionId: made.subscriptionId, pageUrl: made.pageUrl };
  }

  /** The subscription and its charges since `from`. */
  async readSubscription(subscriptionId: string, from: Date): Promise<MonoSubscription> {
    const id = encodeURIComponent(subscriptionId);
    const [state, history] = (await Promise.all([
      this.call('GET', `/subscription/status?subscriptionId=${id}`),
      this.call('GET', `/subscription/payments?subscriptionId=${id}&limit=100&dateFrom=${encodeURIComponent(from.toISOString())}`),
    ])) as [
      { status?: string; nextChargeDate?: string },
      { payments?: Array<{ status?: string; amount?: number; ccy?: number; chargedAt?: string }> },
    ];
    if (!state?.status) throw new Error('Mono answered without a subscription status');
    return {
      status: state.status,
      nextChargeAt: toDate(state.nextChargeDate),
      payments: (history?.payments ?? []).flatMap((p) => {
        const chargedAt = toDate(p.chargedAt);
        return chargedAt && p.status ? [{ status: p.status, amount: p.amount ?? 0, currency: p.ccy ?? 980, chargedAt }] : [];
      }),
    };
  }

  /** Stops the charges of a subscription that was paid. */
  async cancelSubscription(subscriptionId: string): Promise<void> {
    await this.call('POST', '/subscription/edit', { subscriptionId, action: 'cancel' });
  }

  /** Closes a checkout nobody paid. */
  async removeSubscription(subscriptionId: string): Promise<void> {
    await this.call('POST', '/subscription/remove', { subscriptionId });
  }

  /** Whether Mono signed this body (ECDSA over SHA-256). The key is fetched again once if it doesn't match: Mono may change it. */
  async verifySignature(body: Buffer, signature: string): Promise<boolean> {
    if (!this.available) return false;
    try {
      if (matches(await this.getPublicKey(), body, signature)) return true;
      if (this.publicKey && Date.now() - this.publicKey.fetchedAt < KEY_REFETCH_MS) return false;
      this.publicKey = null;
      return matches(await this.getPublicKey(), body, signature);
    } catch (err) {
      this.logger.error(`Checking Mono's signature failed: ${(err as Error).message}`);
      return false;
    }
  }

  private async getPublicKey(): Promise<string> {
    if (!this.publicKey) {
      const data = (await this.call('GET', '/pubkey')) as { key: string };
      this.publicKey = { pem: Buffer.from(data.key, 'base64').toString('utf-8'), fetchedAt: Date.now() };
    }
    return this.publicKey.pem;
  }

  private async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: { 'X-Token': this.key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await res.text();
    if (!res.ok) throw new MonoError(path.replace(/\?.*/, ''), res.status, text.slice(0, 200));
    return text ? JSON.parse(text) : {};
  }
}

function matches(pem: string, body: Buffer, signature: string): boolean {
  return crypto.createVerify('SHA256').update(body).verify(pem, Buffer.from(signature, 'base64'));
}

function toDate(value: string | undefined): Date | null {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}
