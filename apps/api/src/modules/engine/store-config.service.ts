import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { StoreConfig } from './entities/store-config.entity';
import { OnboardingReadiness } from '../onboarding/onboarding-readiness.service';
import { OnboardingService } from '../onboarding/onboarding.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { TelegramCommand, TelegramService } from '../notifications/telegram.service';
import { profileRunner } from '../agent/profiles/agent-profile';
import { agencyConfigState } from '../agent/profiles/agency/agency-config';
import { returnedRows } from '../../common/db';
import { forStore, RESUME_COMMAND, STOP_COMMAND, STOP_REMINDER_HOURS, stopText } from './store-stop-text';
import { ReplyDraftsService } from '../reply-drafts/reply-drafts.service';

export const OPERATING_MODES = ['learning', 'active', 'hybrid', 'paused'] as const;
export type OperatingMode = (typeof OPERATING_MODES)[number];

/** What a mode change did, or why it didn't happen. */
export type ModeChange = { ok: true; wentLive: boolean } | { ok: false; missing: string[] };

/** Which agent answers for a store, and what a superadmin needs to know before switching it. */
export interface AgentProfileState {
  agentProfile: string;
  operatingMode: OperatingMode;
  /** `flow_config.agency`: missing, or whether the agency agent could run on it. */
  agencyConfig: 'valid' | 'invalid' | 'drafts' | 'missing';
  /** Conversations outside the owner's test chat, lead briefs, active products. */
  counts: { conversations: number; leads: number; products: number };
}

/** What «/stop» did: paused the store, or found it paused already (`resumable`: it knows the mode to return to). */
export type StopResult = { stopped: true; was: OperatingMode } | { stopped: false; resumable: boolean };

/** What «/resume» did, or why it didn't. `rearmed`: conversations whose contact wrote during the pause. */
export type ResumeResult =
  | { ok: true; mode: OperatingMode; rearmed: number }
  | { ok: false; reason: 'not_paused'; mode: OperatingMode }
  | { ok: false; reason: 'no_mode' }
  | { ok: false; reason: 'not_ready'; missing: string[] };

/** What a profile switch did, or why it didn't happen. `paused`: the store was active and its new agent can't be. */
export type ProfileChange =
  | { ok: true; changed: boolean; paused: boolean; state: AgentProfileState }
  | { ok: false; reason: 'unknown_profile' | 'not_found' };

/** The modes in which the store's agent sends real customers something. */
const sends = (mode: string | null | undefined): boolean => mode === 'active' || mode === 'hybrid';

/**
 * The store's operating mode: `paused`, `learning` (drafts next to the
 * manager's replies, nothing sent), `active` (answers customers) or `hybrid`
 * (stage 6: each reply goes out only after the team approves it in Telegram).
 * One place for the rules, used by the admin's config endpoint and by the
 * Claude connector.
 */
@Injectable()
export class StoreConfigService implements OnModuleInit {
  private readonly logger = new Logger(StoreConfigService.name);

  constructor(
    @InjectRepository(StoreConfig) private readonly configRepo: Repository<StoreConfig>,
    private readonly readiness: OnboardingReadiness,
    private readonly telegram: TelegramService,
    private readonly onboarding: OnboardingService,
    private readonly subscriptions: SubscriptionsService,
    private readonly config: ConfigService,
    private readonly replyDrafts: ReplyDraftsService,
  ) {}

  /** «/stop» and «/resume» in a store's Telegram chat, with their lines in the bot's menu. */
  onModuleInit(): void {
    this.telegram.onCommand(STOP_COMMAND.command, (command) => this.stopCommand(command), STOP_COMMAND.description);
    this.telegram.onCommand(RESUME_COMMAND.command, (command) => this.resumeCommand(command), RESUME_COMMAND.description);
  }

  /**
   * Put the new mode on a config that the caller then saves. Turning the bot
   * on is checked here, not only in the admin: a store with no catalog or
   * notes would answer real customers with nothing to say.
   *
   * Each mode also needs the owner's permission for the Direct
   * (`DirectPermissionsService`): active needs `reply_permission`, learning
   * `read_permission`. Not skipped for a superadmin: it is the owner's to give.
   *
   * A store whose agent can't answer real contacts can't be active:
   * `profile_not_live` (today only a profile this build doesn't know). A
   * profile with `mustBeReady` (the agency: Instagram, valid agency settings,
   * a Telegram chat for its lead cards) is checked for readiness even for a
   * superadmin: without them it would answer with nowhere to send a lead.
   *
   * `hybrid` is `active` with the team's approval before each reply: the same
   * permission and readiness (its drafts go to the store's Telegram chat), for
   * a profile with `approval` only (`hybrid_unavailable` otherwise). Moving
   * between the two isn't going live again.
   */
  async applyMode(config: StoreConfig, mode: OperatingMode, opts: { skipGate?: boolean } = {}): Promise<ModeChange> {
    const profile = config.agentProfile ?? 'shop';
    const runner = profileRunner(profile);
    if (sends(mode) && !runner?.live) {
      return { ok: false, missing: ['profile_not_live'] };
    }
    if (mode === 'hybrid' && !runner?.approval) return { ok: false, missing: ['hybrid_unavailable'] };
    const wentLive = sends(mode) && !sends(config.operatingMode);
    if (mode !== 'paused' && config.operatingMode !== mode && config.tenantId) {
      const missing = await this.missingPermission(config.tenantId, mode);
      if (missing) return { ok: false, missing: [missing] };
    }
    if (wentLive && (!opts.skipGate || runner?.mustBeReady)) {
      const readiness = await this.readiness.check(config.tenantId, profile);
      if (!readiness.ready) return { ok: false, missing: readiness.missing };
    }
    // A pause remembers the mode it interrupts, for «/resume»; any other change forgets it. `stopped_at` is only
    // «/stop»'s (`stop`), so a mode set here always clears it.
    if (mode === 'paused') {
      if (config.operatingMode !== 'paused') config.stoppedFromMode = config.operatingMode ?? null;
    } else {
      config.stoppedFromMode = null;
    }
    config.stoppedAt = null;
    config.stopRemindedAt = null;
    config.operatingMode = mode;
    if (mode === 'learning' && !config.learningStartedAt) {
      config.learningStartedAt = new Date();
      config.learningNotifiedAt = null;
    } else if (sends(mode)) {
      config.learningStartedAt = null;
      config.learningNotifiedAt = null;
    }
    return { ok: true, wentLive };
  }

  private async missingPermission(tenantId: string, mode: 'active' | 'hybrid' | 'learning'): Promise<string | null> {
    const [row]: Array<{ read: boolean; reply: boolean }> = await this.configRepo.manager.query(
      `SELECT direct_read_allowed_at IS NOT NULL AS read, direct_reply_allowed_at IS NOT NULL AS reply
         FROM tenant_settings WHERE tenant_id = $1`,
      [tenantId],
    );
    if (sends(mode)) return row?.reply ? null : 'reply_permission';
    return row?.read ? null : 'read_permission';
  }

  /** After the config with its new mode is saved. */
  async afterModeSaved(tenantId: string, mode: OperatingMode, wentLive: boolean): Promise<void> {
    if (wentLive) {
      // The free trial runs from the moment the bot answers customers, not from sign-up.
      await this.subscriptions.startTrial(tenantId);
      void this.announceGoLive(tenantId);
    }
    // Turned on, or set to watch first: either way setup is over.
    if (mode !== 'paused') await this.onboarding.markCompleted(tenantId);
    // Replies held for the team's approval belong to hybrid mode: in any other mode nothing held goes out.
    if (mode !== 'hybrid') {
      await this.replyDrafts
        .cancelForStore(tenantId, mode === 'paused' ? 'paused' : 'mode')
        .catch((err) => this.logger.warn(`Cancelling held drafts of ${tenantId} failed: ${(err as Error).message}`));
    }
  }

  /** Change only the mode. */
  async setOperatingMode(tenantId: string, mode: OperatingMode): Promise<ModeChange> {
    const config =
      (await this.configRepo.findOne({ where: { tenantId } })) ?? this.configRepo.create({ tenantId });
    const change = await this.applyMode(config, mode);
    if (!change.ok) return change;
    await this.configRepo.save(config);
    await this.afterModeSaved(tenantId, mode, change.wentLive);
    return change;
  }

  /**
   * «/stop» from the store's Telegram chat: paused at once, in one UPDATE that remembers the mode it had. The turn
   * runner re-reads the mode before it commits a turn and the Instagram send before each part, so nothing more goes
   * out, even from a reply already on its way.
   */
  async stop(tenantId: string): Promise<StopResult> {
    const [row] = returnedRows<{ was: OperatingMode }>(
      await this.configRepo.manager.query(
        `WITH prev AS (SELECT operating_mode FROM store_configs WHERE tenant_id = $1 FOR UPDATE)
         UPDATE store_configs sc
            SET operating_mode = 'paused', stopped_from_mode = prev.operating_mode, stopped_at = now(),
                stop_reminded_at = NULL, updated_at = now()
           FROM prev
          WHERE sc.tenant_id = $1 AND prev.operating_mode <> 'paused'
          RETURNING prev.operating_mode AS was`,
        [tenantId],
      ),
    );
    if (!row) {
      const config = await this.configRepo.findOne({ where: { tenantId } });
      return { stopped: false, resumable: !!config?.stoppedFromMode };
    }
    this.logger.log(`Tenant ${tenantId} paused by /stop (was ${row.was})`);
    // Replies held for the team's approval (hybrid mode) are dropped, and their cards say so.
    await this.replyDrafts
      .cancelForStore(tenantId, 'paused')
      .catch((err) => this.logger.warn(`Cancelling held drafts of ${tenantId} failed: ${(err as Error).message}`));
    return { stopped: true, was: row.was };
  }

  /**
   * «/resume»: back to the mode the store had, through `applyMode`: the owner's permission is still required, and an
   * agency store must still be ready. After «/stop», the conversations whose contact wrote since are answered.
   */
  async resume(tenantId: string): Promise<ResumeResult> {
    const config = await this.configRepo.findOne({ where: { tenantId } });
    if (!config) return { ok: false, reason: 'no_mode' };
    if (config.operatingMode !== 'paused') return { ok: false, reason: 'not_paused', mode: config.operatingMode };
    const mode = config.stoppedFromMode;
    if (!mode) return { ok: false, reason: 'no_mode' };
    const since = config.stoppedAt;
    // Back to the mode it had isn't going live for the first time: a shop a superadmin switched on isn't asked for
    // its catalog and notes again, or a «/stop» there couldn't be undone from the chat. The owner's permission is
    // still required, and so is readiness for a profile that must be ready (the agency: its drafts and lead cards
    // need the Telegram chat, its replies valid settings).
    const change = await this.applyMode(config, mode, { skipGate: true });
    if (!change.ok) return { ok: false, reason: 'not_ready', missing: change.missing };
    await this.configRepo.save(config);
    const rearmed = since ? await this.rearmSince(tenantId, since) : 0;
    this.logger.log(`Tenant ${tenantId} resumed by /resume (${mode}, ${rearmed} conversations picked up)`);
    return { ok: true, mode, rearmed };
  }

  /**
   * Conversations left without a reply by the pause: active Instagram ones whose last message is the contact's,
   * written since two hours before the stop (a reply the stop cut off was to an earlier message) and under 24 hours
   * ago (Instagram's window), and those where the team answered the agent's question and the answer wasn't passed on
   * (the agent's own message may be the last one there). Their reply timer is set to now.
   */
  private async rearmSince(tenantId: string, since: Date): Promise<number> {
    const rows = returnedRows<{ id: string }>(
      await this.configRepo.manager.query(
        `UPDATE conversations c SET reply_due_at = now()
          WHERE c.tenant_id = $1 AND c.channel = 'instagram' AND c.status = 'active' AND c.reply_due_at IS NULL
            AND (SELECT max(m.created_at) FROM messages m WHERE m.conversation_id = c.id AND m.role = 'user')
                > now() - interval '24 hours'
            AND (
              ((SELECT m.role FROM messages m
                 WHERE m.conversation_id = c.id AND m.delivery_status IS DISTINCT FROM 'failed'
                 ORDER BY m.created_at DESC LIMIT 1) = 'user'
               AND (SELECT max(m.created_at) FROM messages m WHERE m.conversation_id = c.id AND m.role = 'user')
                   > $2::timestamptz - interval '2 hours')
              OR EXISTS (SELECT 1 FROM team_questions q
                          WHERE q.conversation_id = c.id AND q.status = 'answered' AND q.relayed_at IS NULL)
            )
          RETURNING c.id`,
        [tenantId, since],
      ),
    );
    return rows.length;
  }

  /** «/stop» in a chat: every store the chat is connected to is paused. A chat no store connected gets no answer. */
  private async stopCommand(command: TelegramCommand): Promise<string | null> {
    const stores = await this.storesOfChat(command.chatId);
    if (stores.length === 0) return null;
    const lines: string[] = [];
    for (const store of stores) {
      const result = await this.stop(store.tenantId);
      const text = result.stopped
        ? stopText.stopped
        : result.resumable
          ? stopText.alreadyPaused
          : stopText.pausedInSettings(this.settingsLink());
      lines.push(forStore(store.name, text, stores.length > 1));
    }
    return lines.join('\n\n');
  }

  /** «/resume» in a chat: every store the chat is connected to goes back to the mode it had. */
  private async resumeCommand(command: TelegramCommand): Promise<string | null> {
    const stores = await this.storesOfChat(command.chatId);
    if (stores.length === 0) return null;
    const lines: string[] = [];
    for (const store of stores) {
      const result = await this.resume(store.tenantId);
      const text = result.ok
        ? stopText.resumed(result.mode, result.rearmed)
        : result.reason === 'not_paused'
          ? stopText.notPaused(result.mode)
          : result.reason === 'no_mode'
            ? stopText.pausedInSettings(this.settingsLink())
            : stopText.notReady(result.missing, this.settingsLink());
      lines.push(forStore(store.name, text, stores.length > 1));
    }
    return lines.join('\n\n');
  }

  private async storesOfChat(chatId: string): Promise<Array<{ tenantId: string; name: string | null }>> {
    const stores = await this.telegram.tenantsOfChat(chatId);
    if (stores.length === 0) return [];
    const names: Array<{ id: string; name: string }> = await this.configRepo.manager.query(
      `SELECT id, name FROM tenants WHERE id = ANY($1::uuid[])`,
      [stores.map((s) => s.tenantId)],
    );
    return stores.map((s) => ({ tenantId: s.tenantId, name: names.find((n) => n.id === s.tenantId)?.name ?? null }));
  }

  private settingsLink(): string | null {
    const admin = (this.config.get<string>('admin.baseUrl') ?? '').replace(/\/$/, '');
    return admin ? `${admin}/settings` : null;
  }

  /**
   * One reminder to the team that the store is still paused, two hours after «/stop»: a forgotten pause means no lead
   * gets an answer. Claimed in one UPDATE; off with the other Telegram workers (the CLI scripts).
   */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async remindStopped(): Promise<void> {
    if (!this.config.get<boolean>('teamQuestions.workerEnabled')) return;
    try {
      const rows = returnedRows<{ tenant_id: string }>(
        await this.configRepo.manager.query(
          `UPDATE store_configs SET stop_reminded_at = now()
            WHERE operating_mode = 'paused' AND stopped_at IS NOT NULL AND stop_reminded_at IS NULL
              AND stopped_at < now() - make_interval(hours => $1)
            RETURNING tenant_id`,
          [STOP_REMINDER_HOURS],
        ),
      );
      for (const row of rows) await this.telegram.postToTenant(row.tenant_id, stopText.reminder);
    } catch (err) {
      this.logger.warn(`The «still paused» reminder failed: ${(err as Error).message}`);
    }
  }

  /** Who gives size advice. The rest of `flow_config.sizing` (e.g. `askMeasurementsFirst`) stays. */
  async setSizingAdvice(tenantId: string, advice: 'recommend' | 'consult'): Promise<void> {
    await this.configRepo.manager.query(
      `UPDATE store_configs
          SET flow_config = COALESCE(flow_config, '{}'::jsonb) || jsonb_build_object('sizing',
                COALESCE(flow_config->'sizing', '{}'::jsonb) || jsonb_build_object('advice', $2::text)),
              updated_at = now()
        WHERE tenant_id = $1`,
      [tenantId, advice],
    );
  }

  /** The store's agent profile with what a switch would touch; null for a tenant that doesn't exist. */
  async agentProfileState(tenantId: string): Promise<AgentProfileState | null> {
    const [row]: Array<{
      agent_profile: string | null;
      operating_mode: OperatingMode | null;
      agency: unknown;
      conversations: number;
      leads: number;
      products: number;
    }> = await this.configRepo.manager.query(
      `SELECT sc.agent_profile, sc.operating_mode, sc.flow_config->'agency' AS agency,
              (SELECT count(*)::int FROM conversations c WHERE c.tenant_id = t.id AND c.channel <> 'test') AS conversations,
              (SELECT count(*)::int FROM lead_briefs lb WHERE lb.tenant_id = t.id) AS leads,
              (SELECT count(*)::int FROM products p WHERE p.tenant_id = t.id AND p.status = 'active') AS products
         FROM tenants t
         LEFT JOIN store_configs sc ON sc.tenant_id = t.id
        WHERE t.id = $1`,
      [tenantId],
    );
    if (!row) return null;
    return {
      agentProfile: row.agent_profile ?? 'shop',
      operatingMode: row.operating_mode ?? 'active',
      agencyConfig: agencyConfigState(row.agency),
      counts: { conversations: row.conversations ?? 0, leads: row.leads ?? 0, products: row.products ?? 0 },
    };
  }

  /**
   * Switch which agent answers for the store (superadmins only, `AdminController`). One UPDATE, which also pauses
   * an active store that isn't ready for its new agent (a `mustBeReady` profile: the agency without Instagram, valid
   * settings or a Telegram chat), so it never answers live with nowhere to send a lead. The other profile's data
   * stays: `flow_config.agency`, lead briefs, orders.
   */
  async setAgentProfile(tenantId: string, profile: string, by: string): Promise<ProfileChange> {
    const runner = profileRunner(profile);
    if (!runner) return { ok: false, reason: 'unknown_profile' };
    const before = await this.agentProfileState(tenantId);
    if (!before) return { ok: false, reason: 'not_found' };
    if (before.agentProfile === profile) return { ok: true, changed: false, paused: false, state: before };

    if (!(await this.configRepo.findOne({ where: { tenantId } }))) {
      await this.configRepo.save(this.configRepo.create({ tenantId }));
    }
    // A store that answers customers (active or hybrid) keeps its mode only when its new agent may answer live, may
    // work in that mode, and the store is ready for it.
    const staysActive =
      runner.live &&
      (before.operatingMode !== 'hybrid' || !!runner.approval) &&
      (!runner.mustBeReady || !sends(before.operatingMode) || (await this.readiness.check(tenantId, profile)).ready);
    const [row] = returnedRows<{ operating_mode: OperatingMode; was: OperatingMode }>(
      await this.configRepo.manager.query(
        `WITH prev AS (SELECT operating_mode FROM store_configs WHERE tenant_id = $1 FOR UPDATE)
         UPDATE store_configs sc
            SET agent_profile = $2,
                operating_mode = CASE WHEN NOT $3::boolean AND prev.operating_mode IN ('active', 'hybrid') THEN 'paused' ELSE prev.operating_mode END,
                updated_at = now()
           FROM prev
          WHERE sc.tenant_id = $1
          RETURNING sc.operating_mode, prev.operating_mode AS was`,
        [tenantId, profile, staysActive],
      ),
    );
    const paused = sends(row?.was) && row?.operating_mode === 'paused';
    if (paused) await this.replyDrafts.cancelForStore(tenantId, 'paused').catch(() => undefined);
    this.logger.log(
      `Agent profile of tenant ${tenantId}: ${before.agentProfile} → ${profile}${paused ? ', paused' : ''} (by ${by})`,
    );
    const state = (await this.agentProfileState(tenantId)) ?? { ...before, agentProfile: profile };
    return { ok: true, changed: true, paused, state };
  }

  private async announceGoLive(tenantId: string): Promise<void> {
    const [tenant]: Array<{ name: string; slug: string }> = await this.configRepo.manager
      .query(`SELECT name, slug FROM tenants WHERE id = $1`, [tenantId])
      .catch(() => []);
    await this.telegram.notifyPlatform(`🚀 AI-агента увімкнено: «${tenant?.name ?? tenantId}» (${tenant?.slug ?? '—'})`);
  }
}
