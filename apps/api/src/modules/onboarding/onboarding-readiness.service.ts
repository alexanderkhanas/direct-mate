import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { agencyConfigState } from '../agent/profiles/agency/agency-config';

/**
 * What must be in place before a store's AI agent may answer customers. A shop: Instagram, a product in stock and
 * the store notes. An agency (stage 3a): Instagram, agency settings that parse, and a connected Telegram chat, or
 * its lead cards would reach nobody.
 */
export type GoLiveRequirement = 'instagram' | 'products' | 'knowledge' | 'agency_config' | 'telegram';

export interface Readiness {
  ready: boolean;
  missing: GoLiveRequirement[];
}

/** Each profile's requirements, in the order the admin lists them. A profile this build doesn't know: the shop's. */
const REQUIREMENTS: Record<string, readonly GoLiveRequirement[]> = {
  shop: ['instagram', 'products', 'knowledge'],
  agency: ['instagram', 'agency_config', 'telegram'],
};

interface ReadinessRow {
  profile: string | null;
  instagram: boolean;
  products: boolean;
  knowledge: boolean;
  telegram: boolean;
  agency: unknown;
}

/**
 * Read from the store's real data, not from flags, so it can't drift. One read covers every profile's
 * requirements; the store's profile (or the one given, for a switch) picks which of them count.
 */
@Injectable()
export class OnboardingReadiness {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async check(tenantId: string, profile?: string): Promise<Readiness> {
    const [row]: ReadinessRow[] = await this.dataSource.query(
      `SELECT
         (SELECT agent_profile FROM store_configs WHERE tenant_id = $1) AS profile,
         EXISTS (SELECT 1 FROM connections
                  WHERE tenant_id = $1 AND type = 'instagram' AND status = 'connected') AS instagram,
         EXISTS (SELECT 1 FROM products p
                   JOIN product_variants v ON v.product_id = p.id AND v.active = true
                   JOIN stock_balances sb ON sb.variant_id = v.id
                  WHERE p.tenant_id = $1 AND p.status = 'active'
                    AND sb.available_qty - sb.reserved_qty - sb.pending_checkout_qty > 0) AS products,
         EXISTS (SELECT 1 FROM store_configs
                  WHERE tenant_id = $1 AND length(btrim(coalesce(knowledge_doc, ''))) > 0) AS knowledge,
         EXISTS (SELECT 1 FROM store_configs
                  WHERE tenant_id = $1
                    AND (coalesce(jsonb_array_length(CASE WHEN jsonb_typeof(handoff_config->'telegramChatIds') = 'array'
                                                          THEN handoff_config->'telegramChatIds' END), 0) > 0
                         OR coalesce(handoff_config->>'telegramChatId', '') <> '')) AS telegram,
         (SELECT flow_config->'agency' FROM store_configs WHERE tenant_id = $1) AS agency`,
      [tenantId],
    );
    const met: Record<GoLiveRequirement, boolean> = {
      instagram: !!row?.instagram,
      products: !!row?.products,
      knowledge: !!row?.knowledge,
      telegram: !!row?.telegram,
      // Settings that parse and at least one service with its prices and summary: the others are drafts.
      agency_config: agencyConfigState(row?.agency) === 'valid',
    };
    const requirements = REQUIREMENTS[profile ?? row?.profile ?? 'shop'] ?? REQUIREMENTS.shop;
    const missing = requirements.filter((key) => !met[key]);
    return { ready: missing.length === 0, missing };
  }
}
