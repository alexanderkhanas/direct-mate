import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import type { LeadChanges } from '../agent/agent.types';
import { profileRunner } from '../agent/profiles/agent-profile';
import { leadCardParams, leadUpdateParams } from '../agent/profiles/agency/agency-brief';
import { parseAgencyConfig, type AgencyConfig } from '../agent/profiles/agency/agency-config';
import { AgentStoreSettingsService, type AgentStoreSettings } from '../agent/store-settings.service';
import { LeadBriefService, type LeadBriefView, type OwedCard } from '../leads/lead-brief.service';
import { TeamDeliveryAlerts } from '../notifications/team-delivery-alerts.service';
import { TelegramService } from '../notifications/telegram.service';
import { clockTime } from '../reply-drafts/reply-drafts-text';
import { notALeadButton } from './engagement/engagement.service';

/** A card that goes out this long after its brief was submitted says when that was. */
const LATE_AFTER_MS = 10 * 60 * 1000;
/** Additions that arrive while a card is being sent are sent right after it, this many times over. */
const MAX_ROUNDS = 3;

/**
 * The team's card for a lead, in their Telegram: what it says, and that it arrives.
 *
 * What is owed is on the brief (`LeadBriefService`): the whole card once a live turn has submitted it, then every
 * addition, recorded by `update_brief` itself, so one made in a turn that sent nothing (the contact wrote again, the
 * agent stayed silent, the turn failed) still reaches the team. The runner asks for it after each live turn; what
 * reached no chat is tried again every 5 minutes, later every 30, for 48 hours. A card can rarely come twice (we
 * stopped between sending it and noting it); it is never lost silently.
 */
@Injectable()
export class LeadCardsService {
  private readonly logger = new Logger(LeadCardsService.name);
  /** Briefs whose card is being sent now. */
  private readonly sending = new Set<string>();
  private checking = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly leads: LeadBriefService,
    private readonly storeSettings: AgentStoreSettingsService,
    private readonly telegram: TelegramService,
    private readonly alerts: TeamDeliveryAlerts,
    private readonly config: ConfigService,
  ) {}

  // ─── Sending ───────────────────────────────────────────────────

  /** After a live turn: what its conversation's briefs owe the team. Never throws. */
  async syncConversation(tenantId: string, conversationId: string, settings: AgentStoreSettings): Promise<void> {
    try {
      for (const id of await this.leads.owedCardsIn(tenantId, conversationId)) await this.sync(id, settings);
    } catch (err) {
      this.logger.error(`Sending the lead cards of ${conversationId} failed: ${(err as Error).message}`);
    }
  }

  /** What reached no chat, tried again; and what has been owed for 48 hours, given up. */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async tick(): Promise<void> {
    if (!this.config.get<boolean>('teamDelivery.workerEnabled') || this.checking || !this.telegram.configured()) return;
    this.checking = true;
    try {
      for (const id of await this.leads.giveUpCards()) this.logger.error(`The card of lead brief ${id} reached no chat in 48 hours: given up`);
      for (const { id, tenantId } of await this.leads.owedCards()) {
        await this.sync(id, await this.storeSettings.load(tenantId)).catch((err) =>
          this.logger.error(`Sending the card of lead brief ${id} failed: ${(err as Error).message}`),
        );
      }
    } catch (err) {
      this.logger.error(`Checking owed lead cards failed: ${(err as Error).message}`);
    } finally {
      this.checking = false;
    }
  }

  private async sync(briefId: string, settings: AgentStoreSettings): Promise<void> {
    if (this.sending.has(briefId)) return;
    this.sending.add(briefId);
    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const owed = await this.leads.claimCard(briefId);
        if (!owed) return;
        if (!(await this.send(owed, settings))) {
          await this.alerts.undelivered({ tenantId: owed.tenantId, what: 'Картка ліда', since: owed.owedSince });
          return;
        }
        // Not settled: the contact added something meanwhile, which is owed now.
        if (await this.leads.cardSettled(briefId, owed.token)) return;
      }
    } finally {
      this.sending.delete(briefId);
    }
  }

  /**
   * One try: the card when none went out yet, else the addition, edited into the card with a one-line reply under it.
   * A card that can't be edited (its messages weren't kept, it was deleted, its chat disconnected) gets «➕ Доповнення до
   * заявки» on its own. False when no chat got it.
   */
  private async send(owed: OwedCard, settings: AgentStoreSettings): Promise<boolean> {
    const { brief, tenantId } = owed;
    const config = this.agencyConfig(settings);
    // The team corrects engagement from the card: «Не лід — не відповідати» mutes the contact.
    const buttons = profileRunner(settings.profile)?.engagement ? [notALeadButton(owed.customerId)] : undefined;
    const customerName = await this.contactName(brief.conversationId);
    const card = leadCardParams(brief, config, { tenantId, customerName });
    if (!owed.posted) {
      const late = brief.submittedAt && Date.now() - brief.submittedAt.getTime() > LATE_AFTER_MS ? brief.submittedAt : null;
      const sent = await this.telegram.notifyLead(card, buttons, late ? { lateSince: this.dayAndTime(late, settings) } : {});
      if (sent.length > 0) await this.leads.cardPosted(brief.id, sent);
      return sent.length > 0;
    }
    if (!owed.changes) return true;
    const update = leadUpdateParams([owed.changes], config, {
      tenantId,
      conversationId: brief.conversationId,
      customerName,
      kind: brief.kind,
    });
    if (owed.messages.length > 0) {
      const text = this.telegram.leadCardMessage(card, { updatedAt: this.clockNow(settings) });
      if (await this.telegram.updateLeadCard(owed.messages, text, buttons, update)) return true;
    }
    return this.telegram.notifyLeadUpdate(update);
  }

  // ─── What it says ──────────────────────────────────────────────

  /** The card as the team would see it (demo: nothing is sent). Null when the brief is gone. */
  async cardText(tenantId: string, briefId: string, settings: AgentStoreSettings | null): Promise<string | null> {
    const brief = await this.leads.byId(tenantId, briefId);
    return brief ? this.telegram.leadCardMessage(await this.paramsOf(tenantId, brief, settings)) : null;
  }

  /** What the team would see for an addition (demo): the line under the card, and the card as it now reads. */
  async updateText(
    tenantId: string,
    conversationId: string,
    briefId: string,
    changes: LeadChanges[],
    settings: AgentStoreSettings | null,
  ): Promise<string> {
    const brief = await this.leads.byId(tenantId, briefId).catch(() => null);
    const params = leadUpdateParams(changes, this.agencyConfig(settings), {
      tenantId,
      conversationId,
      customerName: await this.contactName(conversationId),
      // The brief's kind: a job seeker's city is «Місто», not a store question with the same key.
      kind: brief?.kind,
    });
    if (!brief) return this.telegram.leadUpdateMessage(params);
    const card = await this.paramsOf(tenantId, brief, settings);
    return [this.telegram.leadAddedLine(params), '', this.telegram.leadCardMessage(card, { updatedAt: this.clockNow(settings) })].join('\n');
  }

  /** «Олена @olena.cafe»: the conversation's contact as the team knows them. */
  async contactName(conversationId: string): Promise<string> {
    const [row]: Array<{ full_name: string | null; username: string | null }> = await this.dataSource.query(
      `SELECT cu.full_name, cu.username FROM customers cu JOIN conversations c ON c.customer_id = cu.id WHERE c.id = $1`,
      [conversationId],
    );
    return [row?.full_name, row?.username && `@${row.username}`].filter(Boolean).join(' ') || 'Контакт';
  }

  private async paramsOf(tenantId: string, brief: LeadBriefView, settings: AgentStoreSettings | null) {
    return leadCardParams(brief, this.agencyConfig(settings), {
      tenantId,
      customerName: await this.contactName(brief.conversationId),
    });
  }

  /** The store's agency config, or null when it can't be read (labels then fall back to keys). */
  private agencyConfig(settings: AgentStoreSettings | null): AgencyConfig | null {
    const parsed = parseAgencyConfig(settings?.agencyConfig);
    return parsed.ok ? parsed.config : null;
  }

  /** «14:32» in the store's time zone. */
  private clockNow(settings: AgentStoreSettings | null): string {
    return clockTime(new Date(), settings?.timezone || 'Europe/Kyiv');
  }

  /** «24.12, 14:32» in the store's time zone. */
  private dayAndTime(at: Date, settings: AgentStoreSettings): string {
    const day = (timeZone: string) => at.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit', timeZone });
    const timezone = settings.timezone || 'Europe/Kyiv';
    try {
      return `${day(timezone)}, ${clockTime(at, timezone)}`;
    } catch {
      return `${day('Europe/Kyiv')}, ${clockTime(at, 'Europe/Kyiv')}`;
    }
  }
}
