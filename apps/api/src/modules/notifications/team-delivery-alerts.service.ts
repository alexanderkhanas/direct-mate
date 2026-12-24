import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { TelegramService } from './telegram.service';

/** We hear of it once it has failed for this long: shorter outages are retried without a word. */
const REPORT_AFTER_MS = 30 * 60 * 1000;
/** And at most this often per store. In memory: a restart may repeat one. */
const REPORT_EVERY_MS = 6 * 60 * 60 * 1000;

/** Tells our own chat that a store's team isn't getting what the agent sends it in Telegram. */
@Injectable()
export class TeamDeliveryAlerts {
  private readonly logger = new Logger(TeamDeliveryAlerts.name);
  private readonly reportedAt = new Map<string, number>();

  constructor(
    private readonly dataSource: DataSource,
    private readonly telegram: TelegramService,
  ) {}

  /** `what`: in words («Картка ліда»), never the contact's; `since`: when it was first owed. Never throws. */
  async undelivered({ tenantId, what, since }: { tenantId: string; what: string; since: Date }): Promise<void> {
    if (Date.now() - since.getTime() < REPORT_AFTER_MS) return;
    const last = this.reportedAt.get(tenantId);
    if (last !== undefined && Date.now() - last < REPORT_EVERY_MS) return;
    try {
      const [tenant]: Array<{ name: string; slug: string }> = await this.dataSource.query(`SELECT name, slug FROM tenants WHERE id = $1`, [
        tenantId,
      ]);
      const went = await this.telegram.notifyPlatform(
        [
          `⚠️ ${what}: не доходить у Telegram команди вже понад пів години`,
          `🏪 «${tenant?.name ?? tenantId}» (${tenant?.slug ?? '—'})`,
          'Пробуємо далі, до двох діб. Перевірте, чи бот досі в чаті магазину.',
        ].join('\n'),
      );
      // Telegram may be down for us too: said again at the next try.
      if (went) this.reportedAt.set(tenantId, Date.now());
    } catch (err) {
      this.logger.warn(`Reporting undelivered team messages of ${tenantId} failed: ${(err as Error).message}`);
    }
  }
}
