import { useEffect, useState, type ReactNode } from 'react';
import { Check, Copy } from '../icons';
import { useT, type Lang } from '../../i18n';
import { Button } from '../ui/Button';
import { useHistoryImport, type AgencySettingsDraft } from '../onboarding/historyImport';
import { AgencyCard } from '../settings/agency/parts';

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

/** A part of the draft: its title, how to copy it, and what it holds. */
function DraftBlock({ title, copy, children }: { title: string; copy: string; children: ReactNode }) {
  const { t } = useT();
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-medium text-gray-700">{title}</h3>
        <CopyButton text={copy} label={t('agency.direct_draft.copy')} done={t('agency.direct_draft.copied')} />
      </div>
      {children}
    </section>
  );
}

/**
 * «Що ми дізналися з вашого Direct» (stage 5a, step 2; the «Історія Direct» page's second tab): the draft of the agency's
 * settings that the read of its Direct made (services and the prices the team quoted, «що входить», its questions, what
 * it declines, the call, the replies to job seekers and vendors, lines for its notes, a tone and example replies), read-only, each block with
 * «Копіювати». Nothing is applied by itself: what's right is copied into Settings, the prices checked. Shown once a read
 * has drafted one.
 */
export function DirectDraftCard() {
  const { t, lang } = useT();
  const k = (key: string, params?: Record<string, string | number>) => t(`agency.direct_draft.${key}`, params);
  const { data } = useHistoryImport({ poll: true });
  const draft: AgencySettingsDraft | null | undefined = data?.import?.agency;
  if (!draft) return null;

  const count = (n: number) => <span className="text-xs text-gray-400">{k('count', { n })}</span>;
  const services = draft.services.map((s) => `${s.name}${s.aliases.length ? ` (${s.aliases.join(', ')})` : ''}: ${s.prices.join('; ') || k('no_price')}`);

  return (
    <AgencyCard title={k('title')} description={k('desc')}>
      <p className="text-xs text-gray-500">{k('drafted', { date: dateText(draft.draftedAt, lang), n: draft.conversations })}</p>

      {draft.services.length > 0 && (
        <DraftBlock title={k('services')} copy={services.join('\n')}>
          <ul className="space-y-1">
            {draft.services.map((s, i) => (
              <li key={i} className="text-sm text-gray-800">
                <span className="font-medium">{s.name}</span>
                {s.aliases.length > 0 && <span className="text-gray-500"> ({s.aliases.join(', ')})</span>}
                {': '}
                {s.prices.join('; ') || <span className="text-gray-400">{k('no_price')}</span>} {count(s.count)}
              </li>
            ))}
          </ul>
        </DraftBlock>
      )}

      {draft.includes.map((inc, i) => (
        <DraftBlock key={i} title={k('includes', { service: inc.service || '—' })} copy={inc.text}>
          <p className="whitespace-pre-wrap rounded-md bg-gray-50 px-3 py-2 text-sm text-gray-800">{inc.text}</p>
          {count(inc.count)}
        </DraftBlock>
      ))}

      {draft.questions.length > 0 && (
        <DraftBlock title={k('questions')} copy={draft.questions.map((q) => q.text).join('\n')}>
          <ol className="list-decimal space-y-1 pl-5">
            {draft.questions.map((q, i) => (
              <li key={i} className="text-sm text-gray-800">
                {q.text} {count(q.count)}
              </li>
            ))}
          </ol>
        </DraftBlock>
      )}

      {draft.declined.length > 0 && (
        <DraftBlock title={k('declined')} copy={draft.declined.map((d) => `${d.what}: ${d.reply}`).join('\n')}>
          <ul className="space-y-1">
            {draft.declined.map((d, i) => (
              <li key={i} className="text-sm text-gray-800">
                <span className="font-medium">{d.what}</span>
                {d.reply && <span className="text-gray-600"> — «{d.reply}»</span>} {count(d.count)}
              </li>
            ))}
          </ul>
        </DraftBlock>
      )}

      {(
        [
          ['call', draft.call],
          ['job_seekers', draft.jobSeekerReply],
          ['vendors', draft.vendorReply],
        ] as const
      ).map(([key, item]) =>
        item ? (
          <DraftBlock key={key} title={k(key)} copy={item.text}>
            <p className="text-sm text-gray-800">
              {item.text} {count(item.count)}
            </p>
          </DraftBlock>
        ) : null,
      )}

      {(draft.notes ?? []).length > 0 && (
        <DraftBlock title={k('notes')} copy={(draft.notes ?? []).map((n) => `- ${n.text}`).join('\n')}>
          <ul className="list-disc space-y-1 pl-5">
            {(draft.notes ?? []).map((n, i) => (
              <li key={i} className="text-sm text-gray-800">
                {n.text} {count(n.count)}
              </li>
            ))}
          </ul>
        </DraftBlock>
      )}

      {draft.tone && (
        <DraftBlock title={k('tone')} copy={draft.tone}>
          <p className="text-sm text-gray-800">{draft.tone}</p>
        </DraftBlock>
      )}

      {draft.examples.length > 0 && (
        <DraftBlock
          title={k('examples')}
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
                </p>
              </li>
            ))}
          </ul>
        </DraftBlock>
      )}
    </AgencyCard>
  );
}
