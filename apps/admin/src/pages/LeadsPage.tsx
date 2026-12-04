import { useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, Clock, ContactPage, MessageSquare } from '../components/icons';
import { api } from '../lib/api';
import { cn } from '../lib/cn';
import { useT } from '../i18n';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { EmptyState } from '../components/ui/EmptyState';
import { LoadingState } from '../components/ui/Spinner';

/** Mirrors `LeadListItem` in apps/api/src/modules/leads/lead-list.service.ts. */
interface Lead {
  id: string;
  conversationId: string;
  kind: 'client' | 'job_seeker' | 'vendor' | null;
  status: 'collecting' | 'submitted' | 'expired';
  services: Array<{ key: string; title: string }>;
  referral: boolean;
  contact: { telegram: string | null; phone: string | null; name: string | null; instagramOk: boolean };
  customer: { username: string | null; fullName: string | null };
  answers: Array<{ key: string; label: string; value: string }>;
  missing: string[];
  preferredCallTime: string | null;
  summary: string | null;
  createdAt: string;
  submittedAt: string | null;
  testChat: boolean;
  scrubbedAt: string | null;
}

interface LeadPage {
  items: Lead[];
  page: number;
  limit: number;
  total: number;
}

type StatusFilter = 'all' | 'submitted' | 'collecting';
type KindFilter = 'all' | 'client' | 'job_seeker' | 'vendor';

const STATUS_VARIANT: Record<Lead['status'], 'success' | 'pending' | 'closed'> = {
  submitted: 'success',
  collecting: 'pending',
  expired: 'closed',
};

function when(iso: string): string {
  return new Date(iso).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/**
 * «Ліди» (agency stores): the lead briefs the AI agent collected, newest first. The owner's test chat is left out
 * unless asked for. Where the store's personal-data scrub went through a conversation, its contact, answers and
 * summary are gone; the row says so instead of looking unanswered.
 */
export default function LeadsPage() {
  const { t } = useT();
  const [status, setStatus] = useState<StatusFilter>('all');
  const [kind, setKind] = useState<KindFilter>('all');
  const [includeTest, setIncludeTest] = useState(false);
  const [page, setPage] = useState(1);

  const params = new URLSearchParams({ page: String(page) });
  if (status !== 'all') params.set('status', status);
  if (kind !== 'all') params.set('kind', kind);
  if (includeTest) params.set('includeTest', 'true');

  const { data, isLoading, isError } = useQuery<LeadPage>({
    queryKey: ['leads', status, kind, includeTest, page],
    queryFn: () => api.get(`/leads?${params.toString()}`).then((r) => r.data),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });

  const filtered = status !== 'all' || kind !== 'all' || includeTest;
  const filters: Array<{ key: StatusFilter; label: string }> = [
    { key: 'all', label: t('agency.leads.all') },
    { key: 'submitted', label: t('agency.leads.submitted') },
    { key: 'collecting', label: t('agency.leads.collecting') },
  ];
  const from = data && data.total > 0 ? (data.page - 1) * data.limit + 1 : 0;
  const to = data ? Math.min(data.total, data.page * data.limit) : 0;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">{t('agency.leads.title')}</h1>
        <p className="text-sm text-gray-500 mt-1">
          {t('agency.leads.subtitle')}
          {data && data.total > 0 && ` ${t('agency.leads.total', { n: data.total })}`}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex gap-1 bg-gray-100 rounded-lg p-1 w-fit">
          {filters.map((f) => (
            <button
              key={f.key}
              onClick={() => {
                setStatus(f.key);
                setPage(1);
              }}
              className={cn(
                'px-3 py-1.5 rounded-md text-sm font-medium transition-colors',
                status === f.key ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700',
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
        <select
          value={kind}
          aria-label={t('agency.leads.kind_all')}
          onChange={(e) => {
            setKind(e.target.value as KindFilter);
            setPage(1);
          }}
          className="px-3 py-2 text-sm border border-gray-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-gray-900"
        >
          <option value="all">{t('agency.leads.kind_all')}</option>
          <option value="client">{t('agency.leads.kind_client')}</option>
          <option value="job_seeker">{t('agency.leads.kind_job_seeker')}</option>
          <option value="vendor">{t('agency.leads.kind_vendor')}</option>
        </select>
        <label className="flex items-center gap-2 text-sm text-gray-600 cursor-pointer">
          <input
            type="checkbox"
            checked={includeTest}
            onChange={(e) => {
              setIncludeTest(e.target.checked);
              setPage(1);
            }}
            className="h-4 w-4 rounded border-gray-300 text-gray-900 focus:ring-gray-900"
          />
          {t('agency.leads.show_test')}
        </label>
      </div>

      {isLoading ? (
        <LoadingState />
      ) : isError ? (
        <p className="text-sm text-red-600">{t('agency.leads.load_failed')}</p>
      ) : (
        <div className="bg-white rounded-xl border border-gray-200 divide-y divide-gray-100 overflow-hidden">
          {data?.items.map((lead) => <LeadRow key={lead.id} lead={lead} />)}
          {data?.items.length === 0 &&
            (filtered ? (
              <EmptyState icon={ContactPage} title={t('agency.leads.empty_filter')} />
            ) : (
              <EmptyState icon={ContactPage} title={t('agency.leads.empty_title')} description={t('agency.leads.empty_desc')} />
            ))}
        </div>
      )}

      {data && data.total > data.limit && (
        <div className="flex items-center justify-end gap-3">
          <span className="text-sm text-gray-500">{t('agency.leads.range', { from, to, total: data.total })}</span>
          <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            {t('agency.leads.prev')}
          </Button>
          <Button variant="secondary" size="sm" disabled={to >= data.total} onClick={() => setPage((p) => p + 1)}>
            {t('agency.leads.next')}
          </Button>
        </div>
      )}
    </div>
  );
}

function LeadRow({ lead }: { lead: Lead }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const who = lead.customer.username ? `@${lead.customer.username}` : lead.contact.name || lead.customer.fullName || t('agency.leads.no_name');
  const hasContact = !!(lead.contact.telegram || lead.contact.phone || lead.contact.instagramOk);
  // The scrub cleared it: say so rather than show it as never found out.
  const cleared = !!lead.scrubbedAt && !hasContact && lead.answers.length === 0;

  return (
    <div>
      <div className="flex items-start gap-3 px-5 py-4">
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex min-w-0 flex-1 items-start gap-3 text-left">
          {open ? (
            <ChevronUp className="mt-0.5 h-4 w-4 flex-none text-gray-400" />
          ) : (
            <ChevronDown className="mt-0.5 h-4 w-4 flex-none text-gray-400" />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-gray-900">{who}</span>
              <Badge variant={lead.kind === 'client' ? 'active' : 'default'}>{t(`agency.leads.kind.${lead.kind ?? 'none'}`)}</Badge>
              <Badge variant={STATUS_VARIANT[lead.status]}>{t(`agency.leads.status.${lead.status}`)}</Badge>
              {lead.referral && <Badge variant="handoff">{t('agency.leads.referral')}</Badge>}
              {lead.testChat && <Badge variant="closed">{t('agency.leads.test')}</Badge>}
            </div>
            <p className="text-sm text-gray-600 mt-1 truncate">
              {lead.services.length > 0 ? lead.services.map((s) => s.title).join(', ') : t('agency.leads.no_services')}
            </p>
            <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-gray-400">
              <span>{t('agency.leads.created', { date: when(lead.createdAt) })}</span>
              {lead.submittedAt && <span>{t('agency.leads.submitted_at', { date: when(lead.submittedAt) })}</span>}
              {lead.preferredCallTime && (
                <span className="inline-flex items-center gap-1 text-gray-500">
                  <Clock className="h-3.5 w-3.5" />
                  {t('agency.leads.call_time', { time: lead.preferredCallTime })}
                </span>
              )}
            </div>
          </div>
        </button>
        <Link
          to={`/conversations/${lead.conversationId}`}
          className="inline-flex flex-none items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium text-gray-600 hover:bg-gray-50 hover:text-gray-900"
        >
          <MessageSquare className="h-4 w-4" />
          {t('agency.leads.conversation')}
        </Link>
      </div>

      {open && (
        <div className="space-y-3 bg-gray-50/60 px-5 pb-4 pl-12 pt-1 text-sm">
          {cleared ? (
            <p className="text-gray-500">{t('agency.leads.scrubbed', { date: new Date(lead.scrubbedAt!).toLocaleDateString('uk-UA') })}</p>
          ) : (
            <>
              <div>
                <p className="text-xs font-medium text-gray-500">{t('agency.leads.contact')}</p>
                <p className="text-gray-800">
                  {[
                    lead.contact.name,
                    lead.contact.telegram && `Telegram ${lead.contact.telegram}`,
                    lead.contact.phone,
                    lead.contact.instagramOk && t('agency.leads.in_instagram'),
                  ]
                    .filter(Boolean)
                    .join(' · ') || t('agency.leads.no_contact')}
                </p>
              </div>
              {lead.answers.length > 0 && (
                <div>
                  <p className="text-xs font-medium text-gray-500">{t('agency.leads.answers')}</p>
                  <ul className="mt-0.5 space-y-0.5">
                    {lead.answers.map((a) => (
                      <li key={a.key} className="text-gray-800">
                        <span className="text-gray-500">{a.label}:</span> {a.value}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {lead.missing.length > 0 && (
                <p className="text-gray-600">
                  <span className="text-xs font-medium text-gray-500">{t('agency.leads.missing')}:</span> {lead.missing.join(', ')}
                </p>
              )}
              {lead.summary && (
                <div>
                  <p className="text-xs font-medium text-gray-500">{t('agency.leads.summary')}</p>
                  <p className="text-gray-800">{lead.summary}</p>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
