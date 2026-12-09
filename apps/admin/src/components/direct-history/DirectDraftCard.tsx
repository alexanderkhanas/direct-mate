import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { Check, Copy } from '../icons';
import { useT, type Lang } from '../../i18n';
import type { ManagerExample, TenantSettings } from '../../types';
import { Button } from '../ui/Button';
import { useHistoryImport, type AgencySettingsDraft } from '../onboarding/historyImport';
import { AgencyCard } from '../settings/agency/parts';
import { toDraft } from '../settings/agency/draft';
import { blockSection, draftItems, type DraftBlock } from '../settings/agency/directDraft';

function dateText(iso: string, lang: Lang): string {
  return new Date(iso).toLocaleDateString(lang === 'uk' ? 'uk-UA' : 'en-US', { day: 'numeric', month: 'long', year: 'numeric' });
}

/** «Копіювати»: the block as plain text on the clipboard, «Скопійовано» for two seconds. */
function CopyButton({ text, label, done }: { text: string; label: string; done: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      variant="ghost"
      size="sm"
      className="flex-none"
      onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}
    >
      {copied ? <Check className="mr-1 h-3.5 w-3.5" /> : <Copy className="mr-1 h-3.5 w-3.5" />}
      {copied ? done : label}
    </Button>
  );
}

/** A part of the draft: its title, where in Settings it goes, how to copy it, and what it holds. */
function DraftBlock({ title, block, copy, children }: { title: string; block: DraftBlock; copy: string; children: ReactNode }) {
  const { t } = useT();
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-medium text-gray-700">{title}</h3>
        <div className="flex flex-none items-center gap-1">
          <Link
            to={`/settings/${blockSection(block)}`}
            className="rounded-md px-3 py-1.5 text-xs font-medium text-gray-600 hover:bg-gray-100 hover:text-gray-900"
          >
            {t('agency.direct_draft.in_settings')}
          </Link>
          <CopyButton text={copy} label={t('agency.direct_draft.copy')} done={t('agency.direct_draft.copied')} />
        </div>
      </div>
      {children}
    </section>
  );
}

/**
 * «Що ми дізналися з вашого Direct» (stage 5a, step 2; the «Історія Direct» page's second tab): the draft of the agency's
 * settings that the read of its Direct made (services and the prices the team quoted, «що входить», its questions, what
 * it declines, the call, the replies to job seekers and vendors, lines for its notes, a tone and example replies), read-only, each block with
 * «Копіювати» and a link to the Settings section where its items are added or rejected one by one («З вашого Direct»).
 * Each item says whether the saved settings already have it or the owner rejected it. Nothing is applied by itself.
 * Shown once a read has drafted one.
 */
export function DirectDraftCard() {
  const { t, lang } = useT();
  const k = (key: string, params?: Record<string, string | number>) => t(`agency.direct_draft.${key}`, params);
  const { data } = useHistoryImport({ poll: true });
  const draft: AgencySettingsDraft | null | undefined = data?.import?.agency;
  // What the saved settings hold, to mark the items already in them.
  const { data: config } = useQuery<{ flowConfig?: Record<string, unknown> | null; knowledgeDoc?: string | null }>({
    queryKey: ['store-config'],
    queryFn: () => api.get('/engine/config').then((r) => r.data),
    enabled: !!draft,
  });
  const { data: settings } = useQuery<TenantSettings>({
    queryKey: ['settings'],
    queryFn: () => api.get('/settings').then((r) => r.data),
    enabled: !!draft,
  });
  const { data: examples } = useQuery<ManagerExample[]>({
    queryKey: ['examples'],
    queryFn: () => api.get('/settings/examples').then((r) => r.data),
    enabled: !!draft && draft.examples.length > 0,
  });
  const states = useMemo(() => {
    const byId = new Map<string, 'present' | 'rejected'>();
    if (!draft || !config) return byId;
    const items = draftItems(draft, {
      form: toDraft(config.flowConfig?.agency),
      notes: config.knowledgeDoc ?? '',
      tone: settings ? (settings.brandTonePrompt ?? '') : null,
      examples: examples ?? null,
    });
    for (const item of items) {
      if (item.rejected) byId.set(item.id, 'rejected');
      else if (item.state === 'present') byId.set(item.id, 'present');
    }
    return byId;
  }, [draft, config, settings, examples]);
  if (!draft) return null;

  const count = (n: number) => <span className="text-xs text-gray-400">{k('count', { n })}</span>;
  const status = (id: string) => {
    const state = states.get(id);
    if (!state) return null;
    return (
      <span className={state === 'present' ? 'ml-1 text-xs font-medium text-emerald-700' : 'ml-1 text-xs text-gray-400'}>
        {k(state === 'present' ? 'status_present' : 'status_rejected')}
      </span>
    );
  };
  const services = draft.services.map(
    (s) => `${s.name}${s.aliases.length ? ` (${s.aliases.join(', ')})` : ''}: ${s.priceText?.trim() || s.prices.join('; ') || k('no_price')}`,
  );

  return (
    <AgencyCard title={k('title')} description={k('desc')}>
      <p className="text-xs text-gray-500">{k('drafted', { date: dateText(draft.draftedAt, lang), n: draft.conversations })}</p>

      {draft.services.length > 0 && (
        <DraftBlock title={k('services')} block="services" copy={services.join('\n')}>
          <ul className="space-y-1">
            {draft.services.map((s, i) => (
              <li key={i} className="text-sm text-gray-800">
                <span className="font-medium">{s.name}</span>
                {s.aliases.length > 0 && <span className="text-gray-500"> ({s.aliases.join(', ')})</span>}
                {s.priceText?.trim() ? (
                  ' '
                ) : (
                  <>
                    {': '}
                    {s.prices.join('; ') || <span className="text-gray-400">{k('no_price')}</span>}{' '}
                  </>
                )}
                {count(s.count)}
                {status(`services:${i}`)}
                {s.priceText?.trim() && <p className="whitespace-pre-line text-sm text-gray-700">{s.priceText}</p>}
                {s.summary && <p className="text-xs text-gray-500">{s.summary}</p>}
                {s.priceText?.trim() && s.prices.length > 0 && <p className="text-xs text-gray-400">{k('quotes', { prices: s.prices.join('; ') })}</p>}
              </li>
            ))}
          </ul>
        </DraftBlock>
      )}

      {draft.includes.map((inc, i) => (
        <DraftBlock key={i} title={k('includes', { service: inc.service || '—' })} block="includes" copy={inc.text}>
          <p className="whitespace-pre-wrap rounded-md bg-gray-50 px-3 py-2 text-sm text-gray-800">{inc.text}</p>
          <p>
            {count(inc.count)}
            {status(`includes:${i}`)}
          </p>
        </DraftBlock>
      ))}

      {draft.questions.length > 0 && (
        <DraftBlock title={k('questions')} block="questions" copy={draft.questions.map((q) => q.text).join('\n')}>
          <ol className="list-decimal space-y-1 pl-5">
            {draft.questions.map((q, i) => (
              <li key={i} className="text-sm text-gray-800">
                {q.text} {count(q.count)}
                {status(`questions:${i}`)}
              </li>
            ))}
          </ol>
        </DraftBlock>
      )}

      {draft.declined.length > 0 && (
        <DraftBlock title={k('declined')} block="declined" copy={draft.declined.map((d) => `${d.what}: ${d.reply}`).join('\n')}>
          <ul className="space-y-1">
            {draft.declined.map((d, i) => (
              <li key={i} className="text-sm text-gray-800">
                <span className="font-medium">{d.what}</span>
                {d.reply && <span className="text-gray-600"> — «{d.reply}»</span>} {count(d.count)}
                {status(`declined:${i}`)}
              </li>
            ))}
          </ul>
        </DraftBlock>
      )}

      {(
        [
          ['call', 'call', draft.call],
          ['job_seekers', 'jobSeekerReply', draft.jobSeekerReply],
          ['vendors', 'vendorReply', draft.vendorReply],
        ] as const
      ).map(([key, block, item]) =>
        item ? (
          <DraftBlock key={key} title={k(key)} block={block} copy={item.text}>
            <p className="text-sm text-gray-800">
              {item.text} {count(item.count)}
              {status(block)}
            </p>
          </DraftBlock>
        ) : null,
      )}

      {(draft.notes ?? []).length > 0 && (
        <DraftBlock title={k('notes')} block="notes" copy={(draft.notes ?? []).map((n) => `- ${n.text}`).join('\n')}>
          <ul className="list-disc space-y-1 pl-5">
            {(draft.notes ?? []).map((n, i) => (
              <li key={i} className="text-sm text-gray-800">
                {n.text} {count(n.count)}
                {status(`notes:${i}`)}
              </li>
            ))}
          </ul>
        </DraftBlock>
      )}

      {draft.tone && (
        <DraftBlock title={k('tone')} block="tone" copy={draft.tone}>
          <p className="text-sm text-gray-800">
            {draft.tone}
            {status('tone')}
          </p>
        </DraftBlock>
      )}

      {draft.examples.length > 0 && (
        <DraftBlock
          title={k('examples')}
          block="examples"
          copy={draft.examples.map((e) => `${k('contact')}: ${e.contact}\n${k('agency')}: ${e.agency}`).join('\n\n')}
        >
          <ul className="space-y-2">
            {draft.examples.map((e, i) => (
              <li key={i} className="rounded-md bg-gray-50 px-3 py-2 text-sm">
                <p className="text-gray-600">
                  <span className="font-medium text-gray-700">{k('contact')}:</span> {e.contact}
                </p>
                <p className="mt-0.5 text-gray-800">
                  <span className="font-medium text-gray-700">{k('agency')}:</span> {e.agency}
                  {status(`examples:${i}`)}
                </p>
              </li>
            ))}
          </ul>
        </DraftBlock>
      )}
    </AgencyCard>
  );
}
