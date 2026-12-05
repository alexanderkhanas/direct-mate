import { useT } from '../../../i18n';
import { fieldId, type AgencyDraft } from './draft';
import { Check, ErrorText, Hint, type CardProps } from './parts';

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** The services that have a key (only saved ones do), as the ties list shows them. */
const tieable = (draft: AgencyDraft) => draft.services.flatMap((s) => (s.key ? [{ key: s.key, title: s.title.trim() || s.key }] : []));

/**
 * A question's ties on its folded row: «для всіх послуг», or up to two service names and «ще N». Empty while no
 * service has a key, as the ties list itself is hidden then.
 */
export function questionServicesSummary(draft: AgencyDraft, index: number, t: Translate): string {
  const services = tieable(draft);
  if (services.length === 0) return '';
  const selected = draft.qualification[index].services ?? [];
  if (selected.length === 0) return t('agency.question_services_all_short');
  const names = selected.map((key) => services.find((s) => s.key === key)?.title ?? key);
  const shown = names.slice(0, 2).join(', ');
  return names.length > 2 ? `${shown}, ${t('agency.more', { n: names.length - 2 })}` : shown;
}

/**
 * Which services a question is for (`qualification[].services`): every service while none is ticked. A question tied
 * to services is asked only once the lead names one of them (a fixed-price consultation isn't asked for a budget).
 * Only saved services have keys, so one added since the last save shows up here after saving.
 */
export function QuestionServices({
  draft,
  index,
  update,
  error,
}: {
  draft: AgencyDraft;
  index: number;
  update: CardProps['update'];
  error?: string;
}) {
  const { t } = useT();
  const services = tieable(draft);
  if (services.length === 0) return null;
  const selected = draft.qualification[index].services ?? [];
  const set = (keys: string[]) =>
    update((d) => {
      if (keys.length === 0) delete d.qualification[index].services;
      else d.qualification[index].services = keys;
    });
  return (
    <div id={fieldId(`qualification.${index}.services`)} className="space-y-1.5">
      <p className="text-xs font-medium text-gray-600">{t('agency.question_services')}</p>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <Check checked={selected.length === 0} onChange={(on) => on && set([])} label={t('agency.question_services_all')} />
        {services.map((s) => (
          <Check
            key={s.key}
            checked={selected.includes(s.key)}
            onChange={(on) => set(on ? [...selected, s.key] : selected.filter((k) => k !== s.key))}
            label={s.title}
          />
        ))}
      </div>
      <Hint>{t('agency.question_services_hint')}</Hint>
      {error && <ErrorText>{error}</ErrorText>}
    </div>
  );
}
