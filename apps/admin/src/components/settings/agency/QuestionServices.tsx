import { useT } from '../../../i18n';
import { fieldId, type AgencyDraft } from './draft';
import { Check, ErrorText, Hint, type CardProps } from './parts';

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
  const services = draft.services.flatMap((s) => (s.key ? [{ key: s.key, title: s.title.trim() || s.key }] : []));
  if (services.length === 0) return null;
  const selected = draft.qualification[index].services ?? [];
  const set = (keys: string[]) =>
    update((d) => {
      if (keys.length === 0) delete d.qualification[index].services;
      else d.qualification[index].services = keys;
    });
  return (
    <div id={fieldId(`qualification.${index}.services`)} className="ml-7 space-y-1.5">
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
