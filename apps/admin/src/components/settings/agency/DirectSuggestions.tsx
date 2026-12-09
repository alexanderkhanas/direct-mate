import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../lib/api';
import { useT } from '../../../i18n';
import type { ManagerExample } from '../../../types';
import { Check, Sparkles } from '../../icons';
import { Button } from '../../ui/Button';
import { useRejectDraftItem, type AgencySettingsDraft } from '../../onboarding/historyImport';
import { useAgencyDraft, useOptionalAgencyDraft } from './AgencyDraftProvider';
import { AgencyCard } from './parts';
import { draftItems, type DraftItem, type FormPart } from './directDraft';

/*
 * The draft from the read of the Direct in an agency store's Settings: the notice at the top of a section it filled, the
 * hook the notes and tone cards prefill through, and the reply examples, which are offered one by one.
 */

/**
 * At the top of a form section while the draft's suggestions are in it, unsaved: how many, that they are marked and
 * kept by «Зберегти», and «Прибрати всі», which takes them out and settles the section for this draft.
 */
export function SuggestionNotice({ part }: { part: FormPart }) {
  const { t } = useT();
  const { direct } = useAgencyDraft();
  const n = direct.inForm[part] ?? 0;
  if (n === 0) return null;
  return (
    <div className="flex flex-wrap items-start gap-x-4 gap-y-2 rounded-xl border border-violet-200 bg-violet-50 px-4 py-3">
      <Sparkles className="mt-0.5 h-4 w-4 flex-none text-violet-700" />
      <p className="min-w-0 flex-1 text-sm text-violet-900">{t('agency.suggest_notice', { n })}</p>
      <div className="flex flex-none items-center gap-3">
        <Link to="/direct-history?tab=draft" className="text-xs font-medium text-violet-700 hover:text-violet-900">
          {t('agency.direct_suggest.whole_draft')}
        </Link>
        <Button variant="ghost" size="sm" onClick={() => direct.dismiss(part)}>
          {t('agency.suggest_dismiss')}
        </Button>
      </div>
    </div>
  );
}

/**
 * What the notes or the tone card needs to prefill from the draft: the draft, whether «Знання й тон» has been shown
 * (they fill only then), and `settle`, for their own Save. Null outside an agency store's Settings (the tone card is a
 * shop's too).
 */
export function useDirectPart(part: 'notes' | 'tone' | null): {
  draft: AgencySettingsDraft | null;
  opened: boolean;
  settle: () => void;
} | null {
  const agency = useOptionalAgencyDraft();
  if (!agency || !part) return null;
  return { draft: agency.direct.draft, opened: agency.direct.opened('knowledge'), settle: () => agency.direct.settle([part]) };
}

/**
 * «Приклади з вашого Direct», beside the reply examples: the draft's example exchanges not saved as examples yet, each
 * with «Додати» (saved at once: an example is its own record) and «Відхилити» (kept with the draft); added and
 * rejected ones fold away.
 */
export function DirectExamples() {
  const { t } = useT();
  const k = (key: string, params?: Record<string, string | number>) => t(`agency.direct_suggest.${key}`, params);
  const { card, direct } = useAgencyDraft();
  const draft = direct.draft;
  const qc = useQueryClient();
  const examples = useQuery<ManagerExample[]>({
    queryKey: ['examples'],
    queryFn: () => api.get('/settings/examples').then((r) => r.data),
    enabled: (draft?.examples.length ?? 0) > 0,
  });
  const addExample = useMutation({
    mutationFn: (e: { contact: string; agency: string }) => api.post('/settings/examples', { customerMessage: e.contact, managerReply: e.agency }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['examples'] }),
  });
  const reject = useRejectDraftItem();
  const [added, setAdded] = useState<Set<string>>(() => new Set());
  const [showRejected, setShowRejected] = useState(false);

  if (!draft || draft.examples.length === 0 || !examples.data) return null;
  const items = draftItems(draft, { form: card.draft, notes: null, tone: null, examples: examples.data }).filter((i) => i.block === 'examples');
  const open = items.filter((i) => !i.rejected && (i.state !== 'present' || added.has(i.id)));
  const rejected = items.filter((i) => i.rejected);
  if (open.length === 0 && rejected.length === 0) return null;

  const row = (item: DraftItem) => {
    const busy = (reject.isPending && reject.variables?.item === item.id) || (addExample.isPending && addExample.variables?.agency === item.text);
    let actions: ReactNode;
    if (item.rejected) {
      actions = (
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => reject.mutate({ draftedAt: draft.draftedAt, item: item.id, rejected: false })}>
          {k('restore')}
        </Button>
      );
    } else if (added.has(item.id)) {
      actions = (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
          <Check className="h-3.5 w-3.5" />
          {k('added_saved')}
        </span>
      );
    } else {
      actions = (
        <>
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={() =>
              addExample.mutate(
                { contact: item.contact ?? '', agency: item.text },
                { onSuccess: () => setAdded((current) => new Set(current).add(item.id)) },
              )
            }
          >
            {k('add')}
          </Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => reject.mutate({ draftedAt: draft.draftedAt, item: item.id, rejected: true })}>
            {k('reject')}
          </Button>
        </>
      );
    }
    return (
      <li key={item.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
        <div className={`min-w-0 flex-1 space-y-0.5 ${item.rejected ? 'opacity-60' : ''}`}>
          <p className="text-sm text-gray-600">
            <span className="font-medium text-gray-700">{t('agency.direct_draft.contact')}:</span> {item.contact}
          </p>
          <p className="whitespace-pre-wrap text-sm text-gray-800">
            <span className="font-medium text-gray-700">{t('agency.direct_draft.agency')}: </span>
            {item.text}
          </p>
        </div>
        <div className="flex flex-none items-center gap-1.5">{actions}</div>
      </li>
    );
  };

  return (
    <AgencyCard title={k('examples_title')} description={k('examples_desc')}>
      {open.length > 0 && <ul className="divide-y divide-gray-100">{open.map(row)}</ul>}
      {reject.isError && <p className="text-xs text-red-600">{k('reject_failed')}</p>}
      {addExample.isError && <p className="text-xs text-red-600">{k('example_failed')}</p>}
      {rejected.length > 0 && (
        <div className="space-y-3 border-t border-gray-100 pt-3">
          <button type="button" className="text-xs font-medium text-gray-500 hover:text-gray-900" onClick={() => setShowRejected((v) => !v)}>
            {k(showRejected ? 'hide_rejected' : 'show_rejected', { n: rejected.length })}
          </button>
          {showRejected && <ul className="divide-y divide-gray-100">{rejected.map(row)}</ul>}
        </div>
      )}
    </AgencyCard>
  );
}
