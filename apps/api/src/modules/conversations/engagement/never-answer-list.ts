import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { profileRunner } from '../../agent/profiles/agent-profile';
import { usernameKey } from './engagement-rules';

/** As `parseAgencyConfig` allows: up to this many names. */
export const MAX_NEVER_ANSWER = 500;
/** An Instagram username: letters, digits, dots and underscores, up to 30. */
const USERNAME = /^[a-z0-9._]{1,30}$/;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The agency's never-answer list (`flow_config.agency.engagement.neverAnswer`) changed one name at a time, saved at once:
 * «Не відповідати» and «Прибрати» on the «Історія Direct» page, which has no Save bar. A name is matched as the rules
 * match it (`usernameKey`: «@name», «name» and a profile link are the same entry), so it's never listed twice and a
 * removal takes off every way it was written. Only that key of the settings changes; a store with no agency settings yet
 * gets the list on its own, to be filled around it in Settings.
 */
@Injectable()
export class NeverAnswerList {
  constructor(private readonly dataSource: DataSource) {}

  async add(tenantId: string, raw: unknown): Promise<{ names: string[] }> {
    const key = this.keyOf(raw);
    return this.change(tenantId, (names) => {
      if (names.some((n) => usernameKey(n) === key)) return names;
      if (names.length >= MAX_NEVER_ANSWER) {
        throw new BadRequestException({ message: 'The never-answer list is full', details: { reason: 'list_full' } });
      }
      return [...names, `@${key}`];
    });
  }

  async remove(tenantId: string, raw: unknown): Promise<{ names: string[] }> {
    const key = this.keyOf(raw);
    return this.change(tenantId, (names) => {
      const kept = names.filter((n) => usernameKey(n) !== key);
      return kept.length === names.length ? names : kept;
    });
  }

  private keyOf(raw: unknown): string {
    const key = typeof raw === 'string' ? usernameKey(raw) : '';
    if (!USERNAME.test(key)) {
      throw new BadRequestException({ message: 'Not an Instagram username', details: { reason: 'invalid_username' } });
    }
    return key;
  }

  /** One transaction: the store's row locked, the list read, changed and written back under the same lock. */
  private change(tenantId: string, edit: (names: string[]) => string[]): Promise<{ names: string[] }> {
    return this.dataSource.transaction(async (m) => {
      const [row]: Array<{ flow_config: unknown; agent_profile: string | null }> = await m.query(
        `SELECT flow_config, agent_profile FROM store_configs WHERE tenant_id = $1 FOR UPDATE`,
        [tenantId],
      );
      if (!row) throw new NotFoundException('Store not found');
      if (!profileRunner(row.agent_profile)?.engagement) {
        throw new BadRequestException({ message: 'Only an agency store has a never-answer list', details: { reason: 'not_agency' } });
      }
      const flow = isRecord(row.flow_config) ? row.flow_config : {};
      const agency = isRecord(flow.agency) ? flow.agency : {};
      const engagement = isRecord(agency.engagement) ? agency.engagement : {};
      const names = Array.isArray(engagement.neverAnswer)
        ? engagement.neverAnswer.filter((n): n is string => typeof n === 'string')
        : [];
      const next = edit(names);
      if (next !== names) {
        const updated = { ...flow, agency: { ...agency, engagement: { ...engagement, neverAnswer: next } } };
        await m.query(`UPDATE store_configs SET flow_config = $2::jsonb, updated_at = now() WHERE tenant_id = $1`, [
          tenantId,
          JSON.stringify(updated),
        ]);
      }
      return { names: next };
    });
  }
}
