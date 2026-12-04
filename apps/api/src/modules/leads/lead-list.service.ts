import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { LeadKind, LeadStatus } from './entities/lead-brief.entity';
import { viewOf } from './lead-brief.service';
import { findService, parseAgencyConfig, type AgencyConfig } from '../agent/profiles/agency/agency-config';
import { hasContact, labelFor, missingFor, requiredOpen } from '../agent/profiles/agency/agency-brief';

const STATUSES: readonly LeadStatus[] = ['collecting', 'submitted', 'expired'];
const KINDS: readonly LeadKind[] = ['client', 'job_seeker', 'vendor'];
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;

/** One lead brief as the Leads page shows it: service titles and question labels from the store's current config. */
export interface LeadListItem {
  id: string;
  conversationId: string;
  kind: LeadKind | null;
  status: LeadStatus;
  /** A key the config no longer has keeps the key as its title. */
  services: Array<{ key: string; title: string }>;
  referral: boolean;
  contact: { telegram: string | null; phone: string | null; name: string | null; instagramOk: boolean };
  customer: { username: string | null; fullName: string | null };
  /** In the order of the store's questions, then any other key (a job seeker's city, a vendor's portfolio…). */
  answers: Array<{ key: string; label: string; value: string }>;
  /** Labels of what the team still doesn't know: the required questions open (and the contact, before submitting). */
  missing: string[];
  preferredCallTime: string | null;
  summary: string | null;
  createdAt: Date;
  submittedAt: Date | null;
  /** The owner's own test chat (setup), not a customer. */
  testChat: boolean;
  /**
   * When the store's personal-data scrub last went through the conversation. Contacts, answers, summary and call time
   * may have been cleared then; the page says so instead of showing them as never found out.
   */
  scrubbedAt: Date | null;
}

export interface LeadListPage {
  items: LeadListItem[];
  page: number;
  limit: number;
  total: number;
}

/** The query string as it arrives; validated by `leadListFilters`. */
export interface LeadListQuery {
  status?: string;
  kind?: string;
  includeTest?: string;
  page?: string;
  limit?: string;
}

export interface LeadListFilters {
  status: LeadStatus | null;
  kind: LeadKind | null;
  includeTest: boolean;
  page: number;
  limit: number;
}

export interface LeadRow {
  id: string;
  conversation_id: string;
  kind: LeadKind | null;
  status: LeadStatus;
  services: string[] | null;
  answers: Record<string, string> | null;
  referral: boolean;
  contact_telegram: string | null;
  contact_phone: string | null;
  contact_name: string | null;
  contact_instagram_ok: boolean;
  preferred_call_time: string | null;
  summary: string | null;
  details_sent: string[] | null;
  submitted_at: Date | null;
  created_at: Date;
  channel: string;
  personal_data_scrubbed_at: Date | null;
  username: string | null;
  full_name: string | null;
}

/** Unknown statuses or kinds are refused; the page is at least 1 and the page size 1–100 (25 when not given). */
export function leadListFilters(query: LeadListQuery): LeadListFilters {
  const status = query.status?.trim() || null;
  const kind = query.kind?.trim() || null;
  if (status && !STATUSES.includes(status as LeadStatus)) {
    throw new BadRequestException(`status must be one of ${STATUSES.join(', ')}`);
  }
  if (kind && !KINDS.includes(kind as LeadKind)) throw new BadRequestException(`kind must be one of ${KINDS.join(', ')}`);
  const page = Math.max(1, Math.floor(Number(query.page)) || 1);
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(Number(query.limit)) || DEFAULT_LIMIT));
  return { status: status as LeadStatus | null, kind: kind as LeadKind | null, includeTest: query.includeTest === 'true', page, limit };
}

/** A row for the page. `config` null (missing or invalid): keys stand in for titles and labels, nothing is "missing". */
export function toLeadListItem(row: LeadRow, config: AgencyConfig | null): LeadListItem {
  const brief = viewOf(row);
  const label = (key: string) => (config ? labelFor(key, config, brief.kind) : key);
  const known = new Set(config ? config.qualification.map((q) => q.key) : []);
  const order = [
    ...(config?.qualification ?? []).map((q) => q.key).filter((key) => brief.answers[key]),
    ...Object.keys(brief.answers).filter((key) => !known.has(key)),
  ];
  // After the scrub an empty brief is cleared, not unanswered: don't list its questions as not found out.
  const cleared = !!row.personal_data_scrubbed_at && order.length === 0 && !hasContact(brief);
  const open = !config || cleared
    ? []
    : brief.status === 'submitted'
      ? requiredOpen(brief, config)
      : brief.status === 'collecting'
        ? missingFor(brief, config).beforeSubmit
        : [];
  return {
    id: brief.id,
    conversationId: brief.conversationId,
    kind: brief.kind,
    status: brief.status,
    services: brief.services.map((key) => ({ key, title: (config && findService(config, key)?.title) || key })),
    referral: brief.referral,
    contact: brief.contact,
    customer: { username: row.username, fullName: row.full_name },
    answers: order.map((key) => ({ key, label: label(key), value: brief.answers[key] })),
    missing: open.map(label),
    preferredCallTime: brief.preferredCallTime,
    summary: brief.summary,
    createdAt: row.created_at,
    submittedAt: brief.submittedAt,
    testChat: row.channel === 'test',
    scrubbedAt: row.personal_data_scrubbed_at,
  };
}

// A brief with nothing in it yet: created only to record a «що входить» text sent, before anything was found out.
const NOT_EMPTY = `NOT (lb.status = 'collecting' AND lb.kind IS NULL AND cardinality(lb.services) = 0
  AND lb.answers = '{}'::jsonb AND lb.contact_telegram IS NULL AND lb.contact_phone IS NULL AND lb.contact_name IS NULL
  AND NOT lb.contact_instagram_ok AND lb.preferred_call_time IS NULL AND lb.summary IS NULL)`;

const WHERE = `lb.tenant_id = $1
  AND ($2::text IS NULL OR lb.status = $2)
  AND ($3::text IS NULL OR lb.kind = $3)
  AND ($4::boolean OR c.channel <> 'test')
  AND ${NOT_EMPTY}`;

/**
 * The Leads page (agency stores): the store's lead briefs, newest first. The owner's test chat is left out unless
 * asked for, as the inbox and the orders leave it out. Raw SQL; every query is scoped to the tenant.
 */
@Injectable()
export class LeadListService {
  constructor(private readonly dataSource: DataSource) {}

  async list(tenantId: string, query: LeadListQuery): Promise<LeadListPage> {
    const filters = leadListFilters(query);
    const params = [tenantId, filters.status, filters.kind, filters.includeTest];
    const [rows, counted, configRows] = await Promise.all([
      this.dataSource.query(
        `SELECT lb.id, lb.conversation_id, lb.kind, lb.status, lb.services, lb.answers, lb.referral, lb.contact_telegram,
                lb.contact_phone, lb.contact_name, lb.contact_instagram_ok, lb.preferred_call_time, lb.summary,
                lb.details_sent, lb.submitted_at, lb.created_at, c.channel, c.personal_data_scrubbed_at, cu.username,
                cu.full_name
           FROM lead_briefs lb
           JOIN conversations c ON c.id = lb.conversation_id
           JOIN customers cu ON cu.id = lb.customer_id
          WHERE ${WHERE}
          ORDER BY lb.created_at DESC, lb.id
          LIMIT $5 OFFSET $6`,
        [...params, filters.limit, (filters.page - 1) * filters.limit],
      ) as Promise<LeadRow[]>,
      this.dataSource.query(
        `SELECT count(*)::int AS total
           FROM lead_briefs lb
           JOIN conversations c ON c.id = lb.conversation_id
          WHERE ${WHERE}`,
        params,
      ) as Promise<Array<{ total: number }>>,
      this.dataSource.query(`SELECT flow_config->'agency' AS agency FROM store_configs WHERE tenant_id = $1`, [tenantId]) as Promise<
        Array<{ agency: unknown }>
      >,
    ]);
    const parsed = parseAgencyConfig(configRows[0]?.agency);
    const config = parsed.ok ? parsed.config : null;
    return {
      items: rows.map((row) => toLeadListItem(row, config)),
      page: filters.page,
      limit: filters.limit,
      total: counted[0]?.total ?? 0,
    };
  }
}
