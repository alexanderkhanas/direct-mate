import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { returnedRows } from '../../../common/db';
import { TelegramService } from '../../notifications/telegram.service';

/** A reply is lost, not late, once it has been owed this long with no timer, no lease and nobody working on it. */
const OWED_MINUTES = 3;
/** Tried again this many times; then we are told, so a conversation that breaks every turn doesn't run for ever. */
const MAX_RECOVERIES = 3;
/** A reply still marked as being sent after this long, by nobody here, was cut off. Longer than any send takes. */
const SENDING_MINUTES = 5;
/** Conversations looked at per check, and named in one notice. */
const PER_CHECK = 50;
const NAMED_IN_NOTICE = 10;

/** A reply that was saved and may never have reached Instagram. */
export interface UnsentReply {
  id: string;
  tenant_id: string;
  customer_id: string;
  text: string;
}

/**
 * Finds the replies a crash or an outage left undone. The poller asks once a minute (`InstagramService.poll`).
 *
 * `conversations.reply_owed_since` is set with the contact's message, renewed when the poller claims the conversation,
 * and cleared when its turn has ended, whatever it decided. A turn that never ended leaves it. Answering again is
 * safe: a turn whose reply was already saved finds nothing to answer.
 */
@Injectable()
export class ReplyRecoveryService {
  private readonly logger = new Logger(ReplyRecoveryService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly telegram: TelegramService,
    private readonly config: ConfigService,
  ) {}

  /**
   * The turn claimed at `owedSince` has ended: nothing is owed for it. A message that came meanwhile renewed the mark
   * and keeps it (`owedSince` is the claim's own time, as text: a JS date would lose its microseconds).
   */
  async settled(conversationId: string, owedSince: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE conversations SET reply_owed_since = NULL, reply_recoveries = 0
        WHERE id = $1 AND reply_owed_since = $2::timestamptz`,
      [conversationId, owedSince],
    );
  }

  /**
   * Sets the reply timer again for what was left undone. `running`: the conversations this process is answering.
   * One tried three times, or whose contact last wrote over 24 hours ago (Instagram takes no reply then), is given up
   * and reported to us.
   */
  async rearm(running: string[]): Promise<void> {
    const rows = returnedRows<{ id: string; tenant_id: string; again: boolean }>(
      await this.dataSource.query(
        `WITH lost AS (
           SELECT c.id,
                  c.reply_recoveries < $2 AND EXISTS (
                    SELECT 1 FROM messages m
                     WHERE m.conversation_id = c.id AND m.role = 'user' AND m.created_at > now() - interval '24 hours'
                  ) AS again
             FROM conversations c
            WHERE c.reply_owed_since < now() - make_interval(mins => $3) AND c.reply_due_at IS NULL
              AND (c.processing_until IS NULL OR c.processing_until < now())
              AND NOT (c.id = ANY($1::uuid[]))
            ORDER BY c.reply_owed_since
            LIMIT $4
            FOR UPDATE OF c SKIP LOCKED
         )
         UPDATE conversations c
            SET reply_due_at = CASE WHEN lost.again THEN now() END,
                reply_owed_since = CASE WHEN lost.again THEN c.reply_owed_since END,
                reply_recoveries = CASE WHEN lost.again THEN c.reply_recoveries + 1 ELSE 0 END
           FROM lost
          WHERE c.id = lost.id
          RETURNING c.id, c.tenant_id, lost.again`,
        [running, MAX_RECOVERIES, OWED_MINUTES, PER_CHECK],
      ),
    );
    const again = rows.filter((r) => r.again);
    if (again.length > 0) this.logger.warn(`Answering again ${again.length} conversation(s) left without a reply: ${again.map((r) => r.id).join(', ')}`);
    const givenUp = rows.filter((r) => !r.again);
    if (givenUp.length > 0) await this.reportGivenUp(givenUp);
  }

  /**
   * Replies cut off between being saved and being sent. Marked failed, so the agent's history doesn't claim them; one
   * whose text Meta had already given an id for is marked sent. Returns, once per conversation, those a manager should
   * look at: still the agent's, not already handed over. Never sent again by us: we can't tell how much of it arrived.
   */
  async unsent(running: string[]): Promise<UnsentReply[]> {
    return returnedRows<UnsentReply>(
      await this.dataSource.query(
        `WITH cut AS (
           SELECT m.id, m.conversation_id, m.created_at, m.text, m.raw_payload ->> 'kind' = 'reply' AS is_reply,
                  -- An id for a message with photos may be the photos' own.
                  m.raw_payload -> 'imageUrls' IS NULL
                    AND EXISTS (SELECT 1 FROM instagram_sent_mids s WHERE s.message_id = m.id) AS arrived
             FROM messages m
            WHERE m.delivery_status = 'sending' AND m.created_at < now() - make_interval(mins => $2)
              AND NOT (m.conversation_id = ANY($1::uuid[]))
         ), marked AS (
           UPDATE messages m SET delivery_status = CASE WHEN cut.arrived THEN 'sent' ELSE 'failed' END
             FROM cut WHERE m.id = cut.id
         )
         SELECT c.id, c.tenant_id, c.customer_id, (array_agg(cut.text ORDER BY cut.is_reply DESC NULLS LAST, cut.created_at))[1] AS text
           FROM cut JOIN conversations c ON c.id = cut.conversation_id
          WHERE NOT cut.arrived AND c.status = 'active'
          GROUP BY c.id`,
        [running, SENDING_MINUTES],
      ),
    );
  }

  /** To our own chat: the store and the conversation's link, never the contact's words. */
  private async reportGivenUp(rows: Array<{ id: string; tenant_id: string }>): Promise<void> {
    this.logger.error(`Gave up answering ${rows.map((r) => r.id).join(', ')}`);
    const tenants: Array<{ id: string; name: string }> = await this.dataSource.query(
      `SELECT id, name FROM tenants WHERE id = ANY($1::uuid[])`,
      [[...new Set(rows.map((r) => r.tenant_id))]],
    );
    const names = new Map(tenants.map((t) => [t.id, t.name]));
    const admin = (this.config.get<string>('admin.baseUrl') ?? '').replace(/\/$/, '');
    await this.telegram.notifyPlatform(
      [
        '⚠️ AI-агент так і не відповів: збій повторився кілька разів або минуло 24 години',
        ...rows
          .slice(0, NAMED_IN_NOTICE)
          .map((r) => `🏪 «${names.get(r.tenant_id) ?? r.tenant_id}»: ${admin ? `${admin}/conversations/` : ''}${r.id}`),
        ...(rows.length > NAMED_IN_NOTICE ? [`…і ще ${rows.length - NAMED_IN_NOTICE}`] : []),
      ].join('\n'),
    );
  }
}
