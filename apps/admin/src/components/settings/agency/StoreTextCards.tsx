import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../lib/api';
import { useT } from '../../../i18n';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Input } from '../../ui/Input';
import { Textarea } from '../../ui/Textarea';
import { useDirectTarget } from './DirectSuggestions';

/** The store config fields these cards edit, as `GET /engine/config` returns them. */
interface StoreText {
  knowledgeDoc?: string | null;
  brandConfig?: { welcomeLine?: string | null } | null;
  handoffConfig?: { announceText?: string | null } | null;
}

/**
 * One text of the store config with its own Save, as «Що знає AI-агент» saved it for a shop: the notes, the welcome
 * line, the handoff line. Each sends only its own key (the API merges `brandConfig` and `handoffConfig`, so the other
 * keys stay). It follows the saved value only while nothing is being typed: saving the agency settings refreshes the
 * whole config, and the agency team's answers add lines to the notes, and neither may wipe what is being typed here.
 * `patch` gets the text the edit began from too (`base`): the notes send it, and the API merges the Save with what
 * changed meanwhile; `changedNotice` says so while it applies. `target`: the draft from the Direct may add lines to
 * this text, unsaved («З вашого Direct»).
 */
function StoreTextCard({
  title,
  description,
  hint,
  placeholder,
  rows,
  pick,
  patch,
  changedNotice,
  target,
}: {
  title: string;
  description: string;
  hint?: string;
  placeholder?: string;
  /** A textarea of this many rows; a one-line input without it. */
  rows?: number;
  pick: (config: StoreText) => string;
  patch: (value: string, base: string) => Record<string, unknown>;
  changedNotice?: string;
  target?: 'notes';
}) {
  const { t } = useT();
  const qc = useQueryClient();
  const { data: config } = useQuery<StoreText>({
    queryKey: ['store-config'],
    queryFn: () => api.get('/engine/config').then((r) => r.data),
  });
  const stored = config ? pick(config) : '';
  const [value, setValue] = useState(stored);
  /** The saved text this edit began from. */
  const [base, setBase] = useState(stored);
  const editing = value !== base;
  useDirectTarget(target ?? null, value, setValue);
  useEffect(() => {
    if (editing) return;
    setValue(stored);
    setBase(stored);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stored]);

  const save = useMutation({
    mutationFn: () => api.patch<StoreText>('/engine/config', patch(value, base)),
    onSuccess: (res) => {
      // What was saved, merged or not, is the new starting point.
      const saved = pick(res.data);
      setValue(saved);
      setBase(saved);
      return qc.invalidateQueries({ queryKey: ['store-config'] });
    },
  });

  return (
    <Card>
      <h2 className="text-sm font-semibold text-gray-900 mb-1">{title}</h2>
      <p className="text-xs text-gray-500 mb-4">{description}</p>
      {rows ? (
        <Textarea aria-label={title} value={value} onChange={(e) => setValue(e.target.value)} rows={rows} placeholder={placeholder} />
      ) : (
        <Input aria-label={title} value={value} onChange={(e) => setValue(e.target.value)} placeholder={placeholder} />
      )}
      {hint && <p className="text-xs text-gray-400 mt-1">{hint}</p>}
      {changedNotice && editing && stored !== base && <p className="text-xs text-amber-700 mt-2">{changedNotice}</p>}
      <div className="flex items-center gap-3 mt-4">
        <Button onClick={() => save.mutate()} loading={save.isPending} size="sm">
          {t('common.save')}
        </Button>
        {save.isSuccess && !editing && <span className="text-xs text-emerald-600">{t('settings.saved')}</span>}
      </div>
    </Card>
  );
}

/** «Нотатки агенції» (`knowledgeDoc`): terms, payment, how the work goes. */
export function AgencyNotesCard() {
  const { t } = useT();
  return (
    <StoreTextCard
      title={t('agency.store_notes')}
      description={t('agency.knowledge_desc')}
      hint={t('agency.store_notes_desc')}
      placeholder={t('agency.store_notes_placeholder')}
      rows={12}
      pick={(c) => c.knowledgeDoc ?? ''}
      patch={(notes, base) => ({ knowledgeDoc: notes, knowledgeDocBase: base })}
      changedNotice={t('agency.store_notes_changed')}
      target="notes"
    />
  );
}

/**
 * «Вітальний рядок» (`brandConfig.welcomeLine`); empty clears it. `notSent`: the agency switched announcing the agent as
 * an AI off (`style.announceAi`), so the line is kept but doesn't go out.
 */
export function WelcomeLineCard({ notSent = false }: { notSent?: boolean }) {
  const { t } = useT();
  return (
    <StoreTextCard
      title={t('settings_ext.welcome_line')}
      description={t('settings_ext.welcome_line_desc')}
      {...(notSent && { hint: t('agency.welcome_off_hint') })}
      pick={(c) => c.brandConfig?.welcomeLine ?? ''}
      patch={(line) => ({ brandConfig: { welcomeLine: line.trim() || null } })}
    />
  );
}

/** «Рядок передачі менеджеру» (`handoffConfig.announceText`); empty means the default line. */
export function HandoffLineCard() {
  const { t } = useT();
  return (
    <StoreTextCard
      title={t('settings_ext.handoff_line')}
      description={t('settings_ext.handoff_line_desc')}
      pick={(c) => c.handoffConfig?.announceText ?? ''}
      patch={(line) => ({ handoffConfig: { announceText: line.trim() || null } })}
    />
  );
}
