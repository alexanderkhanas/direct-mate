import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../lib/api';
import { useT } from '../../../i18n';
import type { ManagerExample } from '../../../types';
import { Check } from '../../icons';
import { Button } from '../../ui/Button';
import { useHistoryImport, useRejectDraftItem } from '../../onboarding/historyImport';
import { useAgencyDraft } from './AgencyDraftProvider';
import { AgencyCard } from './parts';
import { SECTION_BLOCKS, addNoteLine, applyToForm, draftItems, type DraftBlock, type DraftItem } from './directDraft';
import type { SectionId } from './sections';

/**
 * The fields outside the agency settings that an item of the draft goes into: the notes and the tone. Each card keeps
 * its own text and Save, so it lends the panel its value and setter while it is on screen (`useDirectTarget`).
 */
type TargetKey = 'notes' | 'tone';
interface Target {
  value: string;
  set: Dispatch<SetStateAction<string>>;
}
interface Targets {
  targets: Partial<Record<TargetKey, Target>>;
  register: (key: TargetKey, target: Target | null) => void;
}

const TargetsContext = createContext<Targets | null>(null);

export function DirectTargetsProvider({ children }: { children: ReactNode }) {
  const [targets, setTargets] = useState<Partial<Record<TargetKey, Target>>>({});
  const register = useCallback(
    (key: TargetKey, target: Target | null) =>
      setTargets((current) => {
        const next = { ...current };
        if (target) next[key] = target;
        else delete next[key];
        return next;
      }),
    [],
  );
  const value = useMemo(() => ({ targets, register }), [targets, register]);
  return <TargetsContext.Provider value={value}>{children}</TargetsContext.Provider>;
}

/** A card's text the draft's items may go into; does nothing outside the agency Settings (a shop's tone card). */
export function useDirectTarget(key: TargetKey | null, value: string, set: Dispatch<SetStateAction<string>>) {
  const register = useContext(TargetsContext)?.register;
  useEffect(() => {
    if (register && key) register(key, { value, set });
  }, [register, key, value, set]);
  useEffect(
    () => () => {
      if (register && key) register(key, null);
    },
    [register, key],
  );
}

const BOLD: DraftBlock[] = ['services', 'declined'];

/**
 * «З вашого Direct», at the top of a Settings section: the items of the agency's settings draft (the read of its
 * Direct, `directDraft.ts`) that go into this section's fields, each with «Додати» (or «Замінити») and «Відхилити».
 * «Додати» fills the field as if the owner typed it, unsaved: the agency settings' bar or the card's own Save keeps
 * it; a reply example is saved at once. Items already in the settings fold under «Уже є», rejected ones under
 * «Відхилені» with «Повернути». Shown once a read has drafted something for the section.
 */
export function DirectSuggestions({ section }: { section: SectionId }) {
  const { t } = useT();
  const k = (key: string, params?: Record<string, string | number>) => t(`agency.direct_suggest.${key}`, params);
  const blocks = SECTION_BLOCKS[section];
  const { card } = useAgencyDraft();
  const targets = useContext(TargetsContext)?.targets ?? {};
  const { data } = useHistoryImport();
  const draft = data?.import?.agency ?? null;

  const qc = useQueryClient();
  const withExamples = !!blocks?.includes('examples') && (draft?.examples.length ?? 0) > 0;
  const examples = useQuery<ManagerExample[]>({
    queryKey: ['examples'],
    queryFn: () => api.get('/settings/examples').then((r) => r.data),
    enabled: withExamples,
  });
  const addExample = useMutation({
    mutationFn: (e: { contact: string; agency: string }) => api.post('/settings/examples', { customerMessage: e.contact, managerReply: e.agency }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['examples'] }),
  });
  const reject = useRejectDraftItem();

  /** Added on this page: they stay in the list, marked, so what was just done stays in view. */
  const [added, setAdded] = useState<Set<string>>(() => new Set());
  const [showPresent, setShowPresent] = useState(false);
  const [showRejected, setShowRejected] = useState(false);
  const draftedAt = draft?.draftedAt;
  useEffect(() => setAdded(new Set()), [draftedAt]);

  if (!blocks || !draft) return null;
  const items = draftItems(draft, {
    form: card.draft,
    notes: targets.notes?.value ?? null,
    tone: targets.tone?.value ?? null,
    examples: examples.data ?? null,
  }).filter((item) => blocks.includes(item.block));
  if (items.length === 0) return null;

  const isAdded = (item: DraftItem) => added.has(item.id);
  const open = items.filter((i) => !i.rejected && (i.state !== 'present' || isAdded(i)));
  const present = items.filter((i) => !i.rejected && i.state === 'present' && !isAdded(i));
  const rejected = items.filter((i) => i.rejected);
  const markAdded = (id: string) => setAdded((current) => new Set(current).add(id));

  const add = (item: DraftItem) => {
    if (item.block === 'examples') {
      addExample.mutate({ contact: item.contact ?? '', agency: item.text }, { onSuccess: () => markAdded(item.id) });
      return;
    }
    if (item.block === 'notes') targets.notes?.set((value) => addNoteLine(value, item.text));
    else if (item.block === 'tone') targets.tone?.set(item.text);
    else card.update((form) => applyToForm(draft, item.id, form));
    markAdded(item.id);
  };
  const setRejected = (item: DraftItem, value: boolean) => reject.mutate({ draftedAt: draft.draftedAt, item: item.id, rejected: value });

  const count = (n?: number) => (n ? <span className="text-xs text-gray-400"> {t('agency.direct_draft.count', { n })}</span> : null);

  const row = (item: DraftItem) => {
    const busy = (reject.isPending && reject.variables?.item === item.id) || (addExample.isPending && addExample.variables?.agency === item.text);
    let actions: ReactNode = null;
    let note: string | null = null;
    if (item.rejected) {
      actions = (
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => setRejected(item, false)}>
          {k('restore')}
        </Button>
      );
    } else if (isAdded(item) || item.state === 'present') {
      actions = (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
          <Check className="h-3.5 w-3.5" />
          {isAdded(item) ? k(item.block === 'examples' ? 'added_saved' : 'added') : k('present')}
        </span>
      );
    } else if (item.state !== 'info') {
      if (item.state === 'replace') note = k('replaces');
      if (item.state === 'no_service') note = k('no_service', { service: item.service ?? '' });
      if (item.state === 'full') note = k('full');
      actions = (
        <>
          {(item.state === 'add' || item.state === 'replace') && (
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => add(item)}>
              {k(item.state === 'replace' ? 'replace' : 'add')}
            </Button>
          )}
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => setRejected(item, true)}>
            {k('reject')}
          </Button>
        </>
      );
    }

    return (
      <li key={item.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
        <div className={`min-w-0 flex-1 space-y-0.5 ${item.rejected ? 'opacity-60' : ''}`}>
          {item.block === 'includes' && <p className="text-xs text-gray-500">{k('for_service', { service: item.service || '—' })}</p>}
          {item.block === 'examples' && (
            <p className="text-sm text-gray-600">
              <span className="font-medium text-gray-700">{t('agency.direct_draft.contact')}:</span> {item.contact}
            </p>
          )}
          <p className="whitespace-pre-wrap text-sm text-gray-800">
            {item.block === 'examples' && <span className="font-medium text-gray-700">{t('agency.direct_draft.agency')}: </span>}
            {BOLD.includes(item.block) ? <span className="font-medium">{item.text}</span> : item.text}
            {count(item.count)}
          </p>
          {item.aliases && item.aliases.length > 0 && <p className="text-xs text-gray-500">{k('aliases', { names: item.aliases.join(', ') })}</p>}
          {item.detail && (
            <p className="text-xs text-gray-500">
              {item.block === 'declined' ? k('reply', { text: item.detail }) : item.block === 'questions' ? k('label', { label: item.detail }) : item.detail}
            </p>
          )}
          {item.prices && (
            <p className="text-xs text-amber-700">{item.prices.length ? k('prices', { prices: item.prices.join('; ') }) : k('no_prices')}</p>
          )}
          {item.block === 'call' && <p className="text-xs text-gray-500">{k('call_hint')}</p>}
          {note && !item.rejected && <p className="text-xs text-gray-500">{note}</p>}
        </div>
        {actions && <div className="flex flex-none items-center gap-1.5">{actions}</div>}
      </li>
    );
  };

  const group = (list: DraftItem[]) =>
    blocks
      .map((block) => [block, list.filter((i) => i.block === block)] as const)
      .filter(([, inBlock]) => inBlock.length > 0)
      .map(([block, inBlock]) => (
        <div key={block} className="space-y-2">
          <h3 className="text-xs font-medium text-gray-500">{k(`block_${block}`)}</h3>
          <ul className="divide-y divide-gray-100">{inBlock.map(row)}</ul>
        </div>
      ));

  return (
    <AgencyCard
      title={k('title')}
      description={[k('desc'), section === 'services' ? k('desc_prices') : '', withExamples ? k('desc_examples') : ''].filter(Boolean).join(' ')}
      aside={
        <Link to="/direct-history?tab=draft" className="text-xs font-medium text-gray-500 hover:text-gray-900">
          {k('whole_draft')}
        </Link>
      }
    >
      {open.length > 0 ? group(open) : <p className="text-sm text-gray-500">{k('all_done')}</p>}
      {reject.isError && <p className="text-xs text-red-600">{k('reject_failed')}</p>}
      {addExample.isError && <p className="text-xs text-red-600">{k('example_failed')}</p>}
      {(present.length > 0 || rejected.length > 0) && (
        <div className="space-y-4 border-t border-gray-100 pt-3">
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {present.length > 0 && (
              <button type="button" className="text-xs font-medium text-gray-500 hover:text-gray-900" onClick={() => setShowPresent((v) => !v)}>
                {k(showPresent ? 'hide_present' : 'show_present', { n: present.length })}
              </button>
            )}
            {rejected.length > 0 && (
              <button type="button" className="text-xs font-medium text-gray-500 hover:text-gray-900" onClick={() => setShowRejected((v) => !v)}>
                {k(showRejected ? 'hide_rejected' : 'show_rejected', { n: rejected.length })}
              </button>
            )}
          </div>
          {showPresent && present.length > 0 && group(present)}
          {showRejected && rejected.length > 0 && group(rejected)}
        </div>
      )}
    </AgencyCard>
  );
}
