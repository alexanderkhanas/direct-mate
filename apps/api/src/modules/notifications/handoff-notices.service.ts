import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ConversationStatus, MessageRole } from '@direct-mate/shared';
import { DataSource } from 'typeorm';
import { returnedRows } from '../../common/db';
import { TeamDeliveryAlerts } from './team-delivery-alerts.service';
import { TelegramService, type HandoffParams } from './telegram.service';

/** What the notice says besides whose it is, as kept on the conversation. */
type StoredNotice = Omit<HandoffParams, 'tenantId' | 'conversationId'>;

/** Tried for this long: after that the conversation is old news, and it waits in the admin. */
const GIVE_UP_HOURS = 48;

const CLEARED = 'handoff_notice = NULL, handoff_notice_at = NULL, handoff_notice_due_at = NULL';

/**
 * «🔔 Нове звернення»: tells the store's team that the agent handed a conversation over, and that they hear it.
 *
 * The notice is kept on the conversation before it is sent and cleared once a chat has it; one that reached none is
 * tried again every 5 minutes, after an hour every 30, for 48 hours, as long as it still matters: the conversation is
 * still a manager's and no manager has written there since.
 */
@Injectable()
export class HandoffNoticesService {
  private readonly logger = new Logger(HandoffNoticesService.name);
  private checking = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly telegram: TelegramService,
    private readonly alerts: TeamDeliveryAlerts,
    private readonly config: ConfigService,
  ) {}

  /** Never throws: a notice mustn't fail the turn. A store with no Telegram chat gets none, and nothing is owed. */
  async send(params: HandoffParams): Promise<void> {
    const at = new Date();
    try {
      if (!this.telegram.configured() || (await this.telegram.chatIdsFor(params.tenantId)).length === 0) return;
      // Not kept (the database failed just now): still sent once.
      const token = await this.keep(params).catch((err) => {
        this.logger.error(`Keeping the handoff notice of ${params.conversationId} failed: ${(err as Error).message}`);
        return null;
      });
      const went = await this.telegram.notifyHandoff(params, at);
      if (went && token) await this.delivered(params.conversationId, token);
    } catch (err) {
      this.logger.error(`Telegram handoff notice for ${params.conversationId} failed: ${(err as Error).message}`);
    }
  }

  @Cron(CronExpression.EVERY_5_MINUTES)
  async tick(): Promise<void> {
    if (!this.config.get<boolean>('teamDelivery.workerEnabled') || this.checking || !this.telegram.configured()) return;
    this.checking = true;
    try {
      await this.dropStale();
      for (const row of await this.claimDue()) {
        const went = await this.telegram.notifyHandoff(
          { ...row.handoff_notice, tenantId: row.tenant_id, conversationId: row.id },
          row.handoff_notice_at,
        );
        if (went) await this.delivered(row.id, row.token);
        else await this.alerts.undelivered({ tenantId: row.tenant_id, what: 'Сповіщення про звернення', since: row.handoff_notice_at });
      }
    } catch (err) {
      this.logger.error(`Sending owed handoff notices failed: ${(err as Error).message}`);
    } finally {
      this.checking = false;
    }
  }

  // ─── internals ─────────────────────────────────────────────────

  /** Kept, with the next try set, so a process that dies while sending doesn't end it. Returns the try's token. */
  private async keep({ tenantId, conversationId, ...notice }: HandoffParams): Promise<string | null> {
    const [row] = returnedRows<{ token: string }>(
      await this.dataSource.query(
        `UPDATE conversations
            SET handoff_notice = $3::jsonb, handoff_notice_at = now(), handoff_notice_due_at = now() + interval '5 minutes'
          WHERE id = $1 AND tenant_id = $2
          RETURNING handoff_notice_due_at::text AS token`,
        [conversationId, tenantId, JSON.stringify(notice)],
      ),
    );
    return row?.token ?? null;
  }

  /** The try with `token` reached a chat. A newer handoff of the same conversation keeps its own notice. */
  private async delivered(conversationId: string, token: string): Promise<void> {
    await this.dataSource.query(`UPDATE conversations SET ${CLEARED} WHERE id = $1 AND handoff_notice_due_at = $2::timestamptz`, [
      conversationId,
      token,
    ]);
  }

  /** No longer news: too old, released back to the agent, or a manager is already writing there. */
  private async dropStale(): Promise<void> {
    await this.dataSource.query(
      `UPDATE conversations c SET ${CLEARED}
        WHERE c.handoff_notice_due_at <= now()
          AND (c.status <> $1 OR c.handoff_notice_at <= now() - make_interval(hours => $2)
               OR EXISTS (SELECT 1 FROM messages m
                           WHERE m.conversation_id = c.id AND m.role = $3 AND m.created_at > c.handoff_notice_at))`,
      [ConversationStatus.HumanInControl, GIVE_UP_HOURS, MessageRole.Manager],
    );
  }

  private async claimDue(): Promise<
    Array<{ id: string; tenant_id: string; handoff_notice: StoredNotice; handoff_notice_at: Date; token: string }>
  > {
    return returnedRows(
      await this.dataSource.query(
        `UPDATE conversations c
            SET handoff_notice_due_at = now() + CASE WHEN c.handoff_notice_at < now() - interval '1 hour' THEN interval '30 minutes' ELSE interval '5 minutes' END
          WHERE c.id IN (SELECT id FROM conversations
                          WHERE handoff_notice_due_at <= now() AND handoff_notice IS NOT NULL
                          ORDER BY handoff_notice_due_at
                          LIMIT 50
                          FOR UPDATE SKIP LOCKED)
          RETURNING c.id, c.tenant_id, c.handoff_notice, c.handoff_notice_at, c.handoff_notice_due_at::text AS token`,
      ),
    );
  }
}
