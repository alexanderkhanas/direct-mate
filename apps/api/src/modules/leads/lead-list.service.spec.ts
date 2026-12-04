import { BadRequestException } from '@nestjs/common';
import { DEMO_AGENCY_CONFIG } from '../../scripts/seed/knowledge/demo-agency';
import { parseAgencyConfig, type AgencyConfig } from '../agent/profiles/agency/agency-config';
import { leadListFilters, LeadListService, toLeadListItem, type LeadRow } from './lead-list.service';

const demo = (): AgencyConfig => {
  const parsed = parseAgencyConfig(DEMO_AGENCY_CONFIG);
  if (!parsed.ok) throw new Error(parsed.errors.join('; '));
  return parsed.config;
};

const ROW: LeadRow = {
  id: 'b1',
  conversation_id: 'c1',
  kind: 'client',
  status: 'submitted',
  services: ['tiktok', 'old_service'],
  answers: { budget: 'до 20 тисяч', portfolio: 'example.com/work', niche: 'кавʼярня' },
  referral: false,
  contact_telegram: '@cafe_demo',
  contact_phone: null,
  contact_name: 'Олена',
  contact_instagram_ok: false,
  preferred_call_time: 'завтра після 15:00',
  summary: 'Кавʼярня, хоче TikTok.',
  details_sent: [],
  submitted_at: new Date('2026-12-03T10:00:00Z'),
  created_at: new Date('2026-12-03T09:50:00Z'),
  channel: 'instagram',
  personal_data_scrubbed_at: null,
  username: 'cafe.demo',
  full_name: null,
};

describe('leadListFilters', () => {
  it('reads the filters, defaults the page and caps its size', () => {
    expect(leadListFilters({})).toEqual({ status: null, kind: null, includeTest: false, page: 1, limit: 25 });
    expect(leadListFilters({ status: 'submitted', kind: 'vendor', includeTest: 'true', page: '3', limit: '500' })).toEqual({
      status: 'submitted',
      kind: 'vendor',
      includeTest: true,
      page: 3,
      limit: 100,
    });
    expect(leadListFilters({ page: '-2', limit: 'x', includeTest: 'yes' })).toMatchObject({ page: 1, limit: 25, includeTest: false });
  });

  it('refuses a status or kind that briefs never have', () => {
    expect(() => leadListFilters({ status: 'won' })).toThrow(BadRequestException);
    expect(() => leadListFilters({ kind: 'friend' })).toThrow(BadRequestException);
  });
});

describe('toLeadListItem', () => {
  it("names services and answers from the store's config, in the order of its questions", () => {
    const item = toLeadListItem(ROW, demo());
    expect(item.services).toEqual([
      { key: 'tiktok', title: 'Ведення TikTok' },
      { key: 'old_service', title: 'old_service' },
    ]);
    expect(item.answers).toEqual([
      { key: 'niche', label: 'Ніша і сторінка', value: 'кавʼярня' },
      { key: 'budget', label: 'Бюджет', value: 'до 20 тисяч' },
      { key: 'portfolio', label: 'Портфоліо', value: 'example.com/work' },
    ]);
    // Submitted: only the required questions still open.
    expect(item.missing).toEqual(['Мета']);
    expect(item).toMatchObject({
      customer: { username: 'cafe.demo', fullName: null },
      contact: { telegram: '@cafe_demo', name: 'Олена' },
      testChat: false,
      scrubbedAt: null,
    });
  });

  it('lists the contact among what is missing while the brief is still collecting', () => {
    const item = toLeadListItem({ ...ROW, status: 'collecting', submitted_at: null, contact_telegram: null, contact_name: null }, demo());
    expect(item.missing).toEqual(['Мета', 'Telegram або телефон']);
  });

  it("shows a scrubbed brief as cleared, not as questions nobody asked", () => {
    const scrubbedAt = new Date('2026-12-08T03:30:00Z');
    const item = toLeadListItem(
      {
        ...ROW,
        answers: {},
        contact_telegram: null,
        contact_name: null,
        preferred_call_time: null,
        summary: null,
        username: null,
        personal_data_scrubbed_at: scrubbedAt,
      },
      demo(),
    );
    expect(item).toMatchObject({ answers: [], missing: [], summary: null, preferredCallTime: null, scrubbedAt });
    expect(item.contact).toEqual({ telegram: null, phone: null, name: null, instagramOk: false });
    expect(item.services.map((s) => s.title)).toEqual(['Ведення TikTok', 'old_service']);
  });

  it('falls back to keys when the config is missing or invalid, and marks the owner\'s test chat', () => {
    const item = toLeadListItem({ ...ROW, channel: 'test' }, null);
    expect(item.services.map((s) => s.title)).toEqual(['tiktok', 'old_service']);
    expect(item.answers.map((a) => a.label)).toEqual(['budget', 'portfolio', 'niche']);
    expect(item).toMatchObject({ missing: [], testChat: true });
  });
});

describe('LeadListService.list', () => {
  function setup(rows: LeadRow[], total: number, agency: unknown = DEMO_AGENCY_CONFIG) {
    const statements: Array<{ sql: string; params: unknown[] }> = [];
    const query = jest.fn(async (sql: string, params: unknown[] = []) => {
      statements.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
      if (sql.includes('count(*)')) return [{ total }];
      if (sql.includes('FROM store_configs')) return [{ agency }];
      return rows;
    });
    return { service: new LeadListService({ query } as never), statements };
  }

  it('reads one page of the tenant\'s briefs, without the test chat and empty briefs unless asked', async () => {
    const { service, statements } = setup([ROW], 26);
    const page = await service.list('t1', { status: 'submitted', page: '2' });
    expect(page).toMatchObject({ page: 2, limit: 25, total: 26 });
    expect(page.items[0].services[0].title).toBe('Ведення TikTok');
    const list = statements.find((s) => s.sql.includes('LIMIT'))!;
    expect(list.sql).toContain('lb.tenant_id = $1');
    expect(list.sql).toContain("($4::boolean OR c.channel <> 'test')");
    expect(list.sql).toContain("NOT (lb.status = 'collecting' AND lb.kind IS NULL");
    expect(list.sql).toContain('ORDER BY lb.created_at DESC');
    expect(list.params).toEqual(['t1', 'submitted', null, false, 25, 25]);
    const count = statements.find((s) => s.sql.includes('count(*)'))!;
    expect(count.params).toEqual(['t1', 'submitted', null, false]);
    const config = statements.find((s) => s.sql.includes('FROM store_configs'))!;
    expect(config.params).toEqual(['t1']);
  });

  it('still lists the briefs when the stored config is broken', async () => {
    const { service } = setup([ROW], 1, { services: [] });
    const page = await service.list('t1', { includeTest: 'true' });
    expect(page.items[0].services.map((s) => s.title)).toEqual(['tiktok', 'old_service']);
  });
});
