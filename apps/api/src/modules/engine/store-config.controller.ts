import { BadRequestException, Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import {
  CurrentUser,
  JwtPayload,
} from '../../common/decorators/current-user.decorator';
import { StoreConfig } from './entities/store-config.entity';
import { OPERATING_MODES, StoreConfigService } from './store-config.service';
import { parseAgencyConfig } from '../agent/profiles/agency/agency-config';
import { withGeneratedKeys } from '../agent/profiles/agency/agency-keys';
import { mergeNotes } from '../team-questions/notes-facts';

/**
 * A `flowConfig` patch that carries `agency` replaces the stored agency config whole, so it is checked whole first:
 * missing keys are generated (`withGeneratedKeys`), then `parseAgencyConfig` runs, and an invalid value is refused
 * with its field errors in `details.agency`. What gets stored is the parsed config (trimmed, defaults written out),
 * so a saved agency config always parses. Clearing it is refused on an agency store, whose agent would go silent.
 * A patch without `agency` isn't checked: a notes save works even while the stored config is broken.
 */
export function checkedFlowPatch(patch: unknown, profile: string | null | undefined): unknown {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !('agency' in patch)) return patch;
  const { agency } = patch as { agency: unknown };
  if (agency === null) {
    if (profile !== 'agency') return patch;
    throw new BadRequestException({
      message: 'An agency store needs its agency settings',
      details: { agency: [{ path: '', code: 'required', message: "flow_config.agency can't be cleared on an agency store" }] },
    });
  }
  const parsed = parseAgencyConfig(withGeneratedKeys(agency));
  if (!parsed.ok) {
    throw new BadRequestException({ message: 'The agency settings have errors', details: { agency: parsed.issues } });
  }
  return { ...(patch as Record<string, unknown>), agency: parsed.config };
}

@ApiTags('engine')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
@Controller('engine')
export class StoreConfigController {
  constructor(
    @InjectRepository(StoreConfig)
    private readonly configRepo: Repository<StoreConfig>,
    private readonly storeConfig: StoreConfigService,
  ) {}

  // ─── Store Config ──────────────────────────────────────────────

  @Get('config')
  async getConfig(@CurrentUser() user: JwtPayload) {
    let config = await this.configRepo.findOne({
      where: { tenantId: user.tenantId },
    });
    if (!config) {
      config = this.configRepo.create({ tenantId: user.tenantId });
      config = await this.configRepo.save(config);
    }
    if (config.agentProfile !== 'agency') return config;
    // An agency store's agent is silent while its config doesn't parse: the admin marks the fields on load.
    const parsed = parseAgencyConfig(config.flowConfig?.agency);
    return { ...config, agencyIssues: parsed.ok ? [] : parsed.issues };
  }

  /**
   * `knowledgeDocBase`: the notes as the owner's edit began. When the notes changed since (the agency team's answers in
   * Telegram add, replace and remove numbered lines), the Save is merged line by line (`mergeNotes`) instead of
   * overwriting them. An agency store's notes aren't saved without it; a shop's form sends none and replaces them.
   */
  @Patch('config')
  async updateConfig(
    @CurrentUser() user: JwtPayload,
    @Body() body: Partial<StoreConfig> & { knowledgeDocBase?: string | null },
  ) {
    let config = await this.configRepo.findOne({
      where: { tenantId: user.tenantId },
    });
    if (!config) {
      config = this.configRepo.create({ tenantId: user.tenantId });
    }
    // An agency's notes also hold what its team answered in Telegram. A save that doesn't say which text it began from
    // (the shop's form, or a tab whose settings never loaded) would replace them all, so it is refused.
    if (config.agentProfile === 'agency' && body.knowledgeDoc !== undefined && body.knowledgeDocBase === undefined) {
      throw new BadRequestException("An agency store's notes need the text the edit began from (knowledgeDocBase)");
    }
    // Shallow-merge jsonb configs instead of replacing them. Admin forms
    // model only a subset of each blob's keys (e.g. FlowConfigSection knows
    // preQualify but not businessType/sizeChart) — a replace would silently
    // destroy every key the form doesn't send. To clear a key, clients send
    // it explicitly with null; omitted keys always survive.
    const mergeJsonb = (
      current: Record<string, unknown> | null | undefined,
      patch: unknown,
    ) => {
      const merged = {
        ...(current ?? {}),
        ...(patch as Record<string, unknown>),
      };
      // An explicit null means "clear this key" — drop it rather than storing
      // `null`, so readers doing `'key' in flowConfig` and `?? default` agree.
      // Note this is the ONLY way a client can remove a key: `undefined` never
      // survives JSON serialisation, so a form that omits a field is
      // indistinguishable from one that never knew about it. That is the point
      // of the merge, and it is why clearing has to be explicit.
      for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
        if (v === null) delete merged[k];
      }
      return merged;
    };

    if (body.brandConfig !== undefined)
      config.brandConfig = mergeJsonb(config.brandConfig, body.brandConfig) as any;
    if (body.flowConfig !== undefined)
      config.flowConfig = mergeJsonb(config.flowConfig, checkedFlowPatch(body.flowConfig, config.agentProfile)) as any;
    if (body.checkoutConfig !== undefined)
      config.checkoutConfig = mergeJsonb(config.checkoutConfig, body.checkoutConfig) as any;
    if (body.escalationConfig !== undefined)
      config.escalationConfig = mergeJsonb(config.escalationConfig, body.escalationConfig) as any;
    if (body.recommendationConfig !== undefined)
      config.recommendationConfig = mergeJsonb(config.recommendationConfig, body.recommendationConfig) as any;
    if (body.handoffConfig !== undefined)
      config.handoffConfig = mergeJsonb(config.handoffConfig, body.handoffConfig) as any;
    if (body.fallbackConfig !== undefined)
      config.fallbackConfig = mergeJsonb(config.fallbackConfig, body.fallbackConfig) as any;
    if (body.knowledgeDoc !== undefined) {
      let notes = typeof body.knowledgeDoc === 'string' ? body.knowledgeDoc : '';
      if (body.knowledgeDocBase !== undefined) {
        const base = typeof body.knowledgeDocBase === 'string' ? body.knowledgeDocBase : '';
        notes = mergeNotes(base, config.knowledgeDoc ?? '', notes);
      }
      config.knowledgeDoc = notes.trim() ? notes : null;
    }
    let change: { wentLive: boolean } | null = null;
    if (body.operatingMode !== undefined) {
      if (!OPERATING_MODES.includes(body.operatingMode)) {
        throw new BadRequestException(`operatingMode must be one of ${OPERATING_MODES.join(', ')}`);
      }
      const result = await this.storeConfig.applyMode(config, body.operatingMode, { skipGate: user.role === 'superadmin' });
      if (!result.ok) {
        // `details` is what AllExceptionsFilter passes through to the client.
        throw new BadRequestException({
          message: 'The store is not ready to go live',
          details: { missing: result.missing },
        });
      }
      change = result;
    }
    const saved = await this.configRepo.save(config);
    if (change) await this.storeConfig.afterModeSaved(user.tenantId, body.operatingMode!, change.wentLive);
    return saved;
  }
}
