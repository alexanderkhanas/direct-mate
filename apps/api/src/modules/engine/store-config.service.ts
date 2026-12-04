import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { StoreConfig } from './entities/store-config.entity';
import { OnboardingReadiness } from '../onboarding/onboarding-readiness.service';
import { OnboardingService } from '../onboarding/onboarding.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { TelegramService } from '../notifications/telegram.service';
import { profileRunner } from '../agent/profiles/agent-profile';
import { parseAgencyConfig } from '../agent/profiles/agency/agency-config';
import { returnedRows } from '../../common/db';

export const OPERATING_MODES = ['learning', 'active', 'paused'] as const;
export type OperatingMode = (typeof OPERATING_MODES)[number];

/** What a mode change did, or why it didn't happen. */
export type ModeChange = { ok: true; wentLive: boolean } | { ok: false; missing: string[] };

/** Which agent answers for a store, and what a superadmin needs to know before switching it. */
export interface AgentProfileState {
  agentProfile: string;
  operatingMode: OperatingMode;
  /** `flow_config.agency`: missing, or whether the agency agent could run on it. */
  agencyConfig: 'valid' | 'invalid' | 'missing';
  /** Conversations outside the owner's test chat, lead briefs, active products. */
  counts: { conversations: number; leads: number; products: number };
}

/** What a profile switch did, or why it didn't happen. `paused`: the store was active and its new agent can't be. */
export type ProfileChange =
  | { ok: true; changed: boolean; paused: boolean; state: AgentProfileState }
  | { ok: false; reason: 'unknown_profile' | 'not_found' };

/**
 * The store's operating mode: `paused`, `learning` (drafts next to the
 * manager's replies, nothing sent) or `active` (answers customers). One place
 * for the rules, used by the admin's config endpoint and by the Claude connector.
 */
@Injectable()
export class StoreConfigService {
  private readonly logger = new Logger(StoreConfigService.name);

  constructor(
    @InjectRepository(StoreConfig) private readonly configRepo: Repository<StoreConfig>,
    private readonly readiness: OnboardingReadiness,
    private readonly telegram: TelegramService,
    private readonly onboarding: OnboardingService,
    private readonly subscriptions: SubscriptionsService,
  ) {}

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
   */
  async applyMode(config: StoreConfig, mode: OperatingMode, opts: { skipGate?: boolean } = {}): Promise<ModeChange> {
    const profile = config.agentProfile ?? 'shop';
    const runner = profileRunner(profile);
    if (mode === 'active' && !runner?.live) {
      return { ok: false, missing: ['profile_not_live'] };
    }
    const wentLive = mode === 'active' && config.operatingMode !== 'active';
    if ((mode === 'active' || mode === 'learning') && config.operatingMode !== mode && config.tenantId) {
      const missing = await this.missingPermission(config.tenantId, mode);
      if (missing) return { ok: false, missing: [missing] };
    }
    if (wentLive && (!opts.skipGate || runner?.mustBeReady)) {
      const readiness = await this.readiness.check(config.tenantId, profile);
      if (!readiness.ready) return { ok: false, missing: readiness.missing };
    }
    config.operatingMode = mode;
    if (mode === 'learning' && !config.learningStartedAt) {
      config.learningStartedAt = new Date();
      config.learningNotifiedAt = null;
    } else if (mode === 'active') {
      config.learningStartedAt = null;
      config.learningNotifiedAt = null;
    }
    return { ok: true, wentLive };
  }

  private async missingPermission(tenantId: string, mode: 'active' | 'learning'): Promise<string | null> {
    const [row]: Array<{ read: boolean; reply: boolean }> = await this.configRepo.manager.query(
      `SELECT direct_read_allowed_at IS NOT NULL AS read, direct_reply_allowed_at IS NOT NULL AS reply
         FROM tenant_settings WHERE tenant_id = $1`,
      [tenantId],
    );
    if (mode === 'active') return row?.reply ? null : 'reply_permission';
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
    if (mode === 'active' || mode === 'learning') await this.onboarding.markCompleted(tenantId);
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
      agencyConfig: row.agency == null ? 'missing' : parseAgencyConfig(row.agency).ok ? 'valid' : 'invalid',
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
    // An active store stays active only when its new agent may answer live and the store is ready for it.
    const staysActive =
      runner.live &&
      (!runner.mustBeReady || before.operatingMode !== 'active' || (await this.readiness.check(tenantId, profile)).ready);
    const [row] = returnedRows<{ operating_mode: OperatingMode; was: OperatingMode }>(
      await this.configRepo.manager.query(
        `WITH prev AS (SELECT operating_mode FROM store_configs WHERE tenant_id = $1 FOR UPDATE)
         UPDATE store_configs sc
            SET agent_profile = $2,
                operating_mode = CASE WHEN NOT $3::boolean AND prev.operating_mode = 'active' THEN 'paused' ELSE prev.operating_mode END,
                updated_at = now()
           FROM prev
          WHERE sc.tenant_id = $1
          RETURNING sc.operating_mode, prev.operating_mode AS was`,
        [tenantId, profile, staysActive],
      ),
    );
    const paused = row?.was === 'active' && row.operating_mode === 'paused';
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
