import { MigrationInterface, QueryRunner } from 'typeorm';
import { legacyPricesText } from '../../modules/agent/profiles/agency/legacy-prices';

/** `PRICES_MAX` in agency-config.ts when this migration was written. */
const MAX = 800;

type Json = Record<string, unknown>;
const record = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);

/**
 * An agency service's prices (`flow_config.agency.services[].prices`) become one text, as the agency states them to a
 * client, and `packages` go into that text: agencies price by package, volume and condition, which amounts in rows
 * didn't hold. Each stored config is rewritten in the wording the agent's services sheet showed (`legacyPricesText`),
 * so a store reads the same to its agent.
 *
 * The amounts and packages as they were are kept beside the config, in `flow_config.agencyPricesV1` (one entry per
 * service, by key), which nothing reads: `down` puts them back for the services that had them and removes the key. A
 * service added after `up` has only its text, which the old schema refuses.
 */
export class AgencyPricesAsText1782600000000 implements MigrationInterface {
  name = 'AgencyPricesAsText1782600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const rows: Array<{ id: string; flow_config: Json }> = await queryRunner.query(
      `SELECT id, flow_config FROM store_configs WHERE jsonb_typeof(flow_config->'agency'->'services') = 'array'`,
    );
    for (const row of rows) {
      const agency = record(row.flow_config.agency);
      if (!agency || !Array.isArray(agency.services)) continue;
      const before: Json[] = [];
      for (const [index, item] of agency.services.entries()) {
        const service = record(item);
        if (!service || (!Array.isArray(service.prices) && !('packages' in service))) continue;
        before.push({
          key: typeof service.key === 'string' ? service.key : null,
          index,
          prices: service.prices ?? null,
          ...('packages' in service && { packages: service.packages }),
        });
        service.prices = legacyPricesText(service.prices, service.packages, MAX);
        delete service.packages;
      }
      if (before.length === 0) continue;
      await queryRunner.query(
        `UPDATE store_configs
            SET flow_config = jsonb_set(jsonb_set(flow_config, '{agency}', $2::jsonb), '{agencyPricesV1}', $3::jsonb), updated_at = now()
          WHERE id = $1`,
        [row.id, JSON.stringify(agency), JSON.stringify(before)],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const rows: Array<{ id: string; flow_config: Json }> = await queryRunner.query(
      `SELECT id, flow_config FROM store_configs WHERE jsonb_typeof(flow_config->'agencyPricesV1') = 'array'`,
    );
    for (const row of rows) {
      const agency = record(row.flow_config.agency);
      const before = (row.flow_config.agencyPricesV1 as unknown[]).map(record).filter((b): b is Json => !!b);
      if (agency && Array.isArray(agency.services)) {
        for (const [index, item] of agency.services.entries()) {
          const service = record(item);
          if (!service) continue;
          const was = before.find((b) => (b.key != null ? b.key === service.key : b.index === index));
          if (!was) continue;
          service.prices = was.prices;
          if ('packages' in was) service.packages = was.packages;
        }
      }
      await queryRunner.query(
        `UPDATE store_configs
            SET flow_config = (CASE WHEN $2::jsonb IS NULL THEN flow_config ELSE jsonb_set(flow_config, '{agency}', $2::jsonb) END) - 'agencyPricesV1',
                updated_at = now()
          WHERE id = $1`,
        [row.id, agency ? JSON.stringify(agency) : null],
      );
    }
  }
}
