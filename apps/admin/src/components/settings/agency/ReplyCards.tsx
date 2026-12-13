import { Input } from '../../ui/Input';
import { useT } from '../../../i18n';
import { ALLOWABLE_RULES, fieldId, FOLLOW_UP_HOURS, type AgencyDraft } from './draft';
import { AgencyCard, Check, ErrorText, Hint, type CardProps } from './parts';

/** «Стиль відповідей»: the longest reply and the call-centre phrases a store may allow. */
export function StyleCard({ draft, update, err }: CardProps) {
  const { t } = useT();
  return (
    <AgencyCard title={t('agency.style')} description={t('agency.style_desc')}>
      <div className="max-w-xs">
        <Input
          id={fieldId('style.maxReplyChars')}
          label={t('agency.style_max_chars')}
          placeholder={t('agency.style_max_chars_ph')}
          type="number"
          inputMode="numeric"
          min={300}
          max={1500}
          step={50}
          value={draft.style.maxReplyChars ?? ''}
          aria-invalid={!!err('style.maxReplyChars')}
          error={err('style.maxReplyChars')}
          onChange={(e) => update((d) => void (d.style.maxReplyChars = e.target.value === '' ? '' : Number(e.target.value)))}
        />
      </div>
      <div id={fieldId('style.allowRules')} className="space-y-1.5">
        <p className="text-sm font-medium text-gray-700">{t('agency.style_allow')}</p>
        {ALLOWABLE_RULES.map((rule) => (
          <Check
            key={rule}
            checked={(draft.style.allowRules ?? []).includes(rule)}
            onChange={(on) =>
              update((d) => {
                const rules = (d.style.allowRules ?? []).filter((r) => r !== rule);
                d.style.allowRules = on ? [...rules, rule] : rules;
              })
            }
            label={t(`agency.allow_${rule}`)}
          />
        ))}
        <Hint>{t('agency.style_allow_hint')}</Hint>
        {err('style.allowRules') && <ErrorText>{err('style.allowRules')}</ErrorText>}
      </div>
    </AgencyCard>
  );
}

/**
 * «Як AI-агент представляється» (`style.announceAi`, on unless set to false): whether the welcome line goes out and the
 * agent may say it is an AI assistant. The hint states what holds either way, so nobody expects more than the switch gives.
 */
export function AnnounceAiCard({ draft, update }: CardProps) {
  const { t } = useT();
  return (
    <AgencyCard title={t('agency.announce_ai_title')} description={t('agency.announce_ai_desc')}>
      <div id={fieldId('style.announceAi')} className="space-y-1.5">
        <Check
          checked={draft.style.announceAi !== false}
          onChange={(on) => update((d) => void (d.style.announceAi = on))}
          label={t('agency.announce_ai_label')}
        />
        <Hint>{t(draft.style.announceAi === false ? 'agency.announce_ai_off_hint' : 'agency.announce_ai_on_hint')}</Hint>
        <Hint>{t('agency.announce_ai_floor')}</Hint>
      </div>
    </AgencyCard>
  );
}

type EngagementNumber = 'replyDelaySeconds' | 'managerPauseHours';

/** One whole number of `engagement`, with its unit after the box; empty means the default (the placeholder). */
function EngagementNumberCard({
  field,
  title,
  description,
  unit,
  placeholder,
  min,
  max,
  draft,
  update,
  err,
}: CardProps & { field: EngagementNumber; title: string; description: string; unit: string; placeholder: string; min: number; max: number }) {
  const path = `engagement.${field}`;
  const value: AgencyDraft['engagement'] = draft.engagement;
  return (
    <AgencyCard title={title} description={description}>
      <div className="flex items-start gap-2">
        <div className="w-32">
          <Input
            id={fieldId(path)}
            aria-label={title}
            placeholder={placeholder}
            type="number"
            inputMode="numeric"
            min={min}
            max={max}
            value={value?.[field] ?? ''}
            aria-invalid={!!err(path)}
            error={err(path)}
            onChange={(e) =>
              update((d) => void (d.engagement = { ...(d.engagement ?? {}), [field]: e.target.value === '' ? '' : Number(e.target.value) }))
            }
          />
        </div>
        <span className="pt-2 text-sm text-gray-500">{unit}</span>
      </div>
    </AgencyCard>
  );
}

/** «Затримка перед відповіддю» (`engagement.replyDelaySeconds`, 5–300). */
export function ReplyDelayCard(props: CardProps) {
  const { t } = useT();
  return (
    <EngagementNumberCard
      {...props}
      field="replyDelaySeconds"
      title={t('agency.reply_delay_title')}
      description={t('agency.reply_delay_hint')}
      unit={t('agency.unit_seconds')}
      placeholder={t('agency.reply_delay_ph')}
      min={5}
      max={300}
    />
  );
}

/**
 * «Відповідати не одразу» (`engagement.replyDelayMinutes`): the reply goes out a random number of minutes after the
 * contact's message, between the two. Both boxes empty: no such delay.
 */
export function ReplyRangeCard({ draft, update, err }: CardProps) {
  const { t } = useT();
  const range = draft.engagement?.replyDelayMinutes;
  const rangeError = err('engagement.replyDelayMinutes.min') ?? err('engagement.replyDelayMinutes.max');
  const box = (end: 'min' | 'max', label: string, low: number, high: number, placeholder: string) => {
    const path = `engagement.replyDelayMinutes.${end}`;
    return (
      <>
        <span className="pt-2 text-sm text-gray-500">{label}</span>
        <div className="w-24">
          <Input
            id={fieldId(path)}
            aria-label={`${t('agency.reply_range_title')}: ${label}`}
            placeholder={placeholder}
            type="number"
            inputMode="numeric"
            min={low}
            max={high}
            value={range?.[end] ?? ''}
            aria-invalid={!!err(path)}
            onChange={(e) =>
              update((d) => {
                const now = d.engagement?.replyDelayMinutes ?? { min: '', max: '' };
                d.engagement = {
                  ...(d.engagement ?? {}),
                  replyDelayMinutes: { ...now, [end]: e.target.value === '' ? '' : Number(e.target.value) },
                };
              })
            }
          />
        </div>
      </>
    );
  };
  return (
    <AgencyCard title={t('agency.reply_range_title')} description={t('agency.reply_range_hint')}>
      <div className="flex flex-wrap items-start gap-2">
        {box('min', t('agency.reply_range_from'), 0, 60, '2')}
        {box('max', t('agency.reply_range_to'), 1, 120, '15')}
        <span className="pt-2 text-sm text-gray-500">{t('agency.unit_minutes')}</span>
      </div>
      {/* One line under the row: the boxes are too narrow for a message. */}
      {rangeError && <ErrorText>{rangeError}</ErrorText>}
    </AgencyCard>
  );
}

/**
 * «Нагадати, якщо клієнт замовк» (`engagement.followUp`, stage 7): after how many hours without an answer to the AI
 * agent's message it reminds once, and the hours it may do so in (10:00–20:00 unless changed). «через» empty: no
 * reminders.
 */
export function FollowUpCard({ draft, update, err }: CardProps) {
  const { t } = useT();
  const followUp = draft.engagement?.followUp;
  const change = (patch: Partial<NonNullable<AgencyDraft['engagement']>['followUp']>) =>
    update((d) => {
      const now = d.engagement?.followUp ?? { afterHours: '', from: '', to: '' };
      d.engagement = { ...(d.engagement ?? {}), followUp: { ...now, ...patch } };
    });
  const hoursError = err('engagement.followUp.from') ?? err('engagement.followUp.to');
  const time = (end: 'from' | 'to', label: string) => {
    const path = `engagement.followUp.${end}`;
    return (
      <>
        <span className="pt-2 text-sm text-gray-500">{label}</span>
        <div className="w-36">
          <Input
            id={fieldId(path)}
            aria-label={`${t('agency.follow_up_title')}: ${label}`}
            type="time"
            value={followUp?.[end] || FOLLOW_UP_HOURS[end]}
            aria-invalid={!!err(path)}
            onChange={(e) => change({ [end]: e.target.value })}
          />
        </div>
      </>
    );
  };
  return (
    <AgencyCard title={t('agency.follow_up_title')} description={t('agency.follow_up_desc')}>
      <div className="flex flex-wrap items-start gap-2">
        <span className="pt-2 text-sm text-gray-500">{t('agency.follow_up_after')}</span>
        <div className="w-24">
          <Input
            id={fieldId('engagement.followUp.afterHours')}
            aria-label={`${t('agency.follow_up_title')}: ${t('agency.follow_up_after')}`}
            placeholder="4"
            type="number"
            inputMode="numeric"
            min={1}
            max={20}
            value={followUp?.afterHours ?? ''}
            aria-invalid={!!err('engagement.followUp.afterHours')}
            onChange={(e) => change({ afterHours: e.target.value === '' ? '' : Number(e.target.value) })}
          />
        </div>
        <span className="pt-2 text-sm text-gray-500">{t('agency.unit_hours')}</span>
      </div>
      {err('engagement.followUp.afterHours') && <ErrorText>{err('engagement.followUp.afterHours')}</ErrorText>}
      <div className="flex flex-wrap items-start gap-2">
        {time('from', t('agency.follow_up_from'))}
        {time('to', t('agency.follow_up_to'))}
      </div>
      {hoursError && <ErrorText>{hoursError}</ErrorText>}
      <Hint>{t('agency.follow_up_hint')}</Hint>
    </AgencyCard>
  );
}

/** «Пауза після відповіді менеджера» (`engagement.managerPauseHours`, 1–168). */
export function ManagerPauseCard(props: CardProps) {
  const { t } = useT();
  return (
    <EngagementNumberCard
      {...props}
      field="managerPauseHours"
      title={t('agency.manager_pause_title')}
      description={t('agency.manager_pause_hint')}
      unit={t('agency.unit_hours')}
      placeholder={t('agency.manager_pause_ph')}
      min={1}
      max={168}
    />
  );
}
