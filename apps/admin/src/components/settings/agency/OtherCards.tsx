import { Info } from '../../icons';
import { Input } from '../../ui/Input';
import { Textarea } from '../../ui/Textarea';
import { useT } from '../../../i18n';
import { LEN, fieldId } from './draft';
import { AgencyCard, Hint, type CardProps } from './parts';
import { ContactLists } from './ContactLists';

/** A note about what isn't used yet. */
function Note({ children }: { children: string }) {
  return (
    <p className="flex items-start gap-2 rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-600">
      <Info className="mt-px h-4 w-4 flex-none text-gray-400" />
      <span>{children}</span>
    </p>
  );
}

/** «Кандидати і підрядники»: the form link and the two fixed replies. */
export function HiringCard({ draft, update, err }: CardProps) {
  const { t } = useT();
  return (
    <AgencyCard title={t('agency.hiring_title')} description={t('agency.hiring_desc')}>
      <Input
        id={fieldId('hiring.formUrl')}
        label={t('agency.hiring_form')}
        placeholder="https://"
        maxLength={LEN.url}
        value={draft.hiring.formUrl}
        aria-invalid={!!err('hiring.formUrl')}
        error={err('hiring.formUrl')}
        onChange={(e) => update((d) => void (d.hiring.formUrl = e.target.value))}
      />
      <Textarea
        id={fieldId('hiring.reply')}
        label={t('agency.hiring_reply')}
        rows={3}
        maxLength={LEN.hiringReply}
        value={draft.hiring.reply}
        aria-invalid={!!err('hiring.reply')}
        error={err('hiring.reply')}
        onChange={(e) => update((d) => void (d.hiring.reply = e.target.value))}
      />
      <Textarea
        id={fieldId('vendor.reply')}
        label={t('agency.vendor_reply')}
        rows={3}
        maxLength={LEN.vendorReply}
        value={draft.vendor.reply}
        aria-invalid={!!err('vendor.reply')}
        error={err('vendor.reply')}
        onChange={(e) => update((d) => void (d.vendor.reply = e.target.value))}
      />
    </AgencyCard>
  );
}

/** «Дзвінки»: who the call is with and how long. The calendar's slot rules come with stage 4 and aren't shown. */
export function CallsCard({ draft, update, err }: CardProps) {
  const { t } = useT();
  return (
    <AgencyCard title={t('agency.calls_title')} description={t('agency.calls_desc')}>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Input
          id={fieldId('call.with')}
          label={t('agency.call_with')}
          placeholder={t('agency.call_with_ph')}
          maxLength={LEN.callWith}
          value={draft.call.with}
          aria-invalid={!!err('call.with')}
          error={err('call.with')}
          onChange={(e) => update((d) => void (d.call.with = e.target.value))}
        />
        <Input
          id={fieldId('call.minutes')}
          label={t('agency.call_minutes')}
          type="number"
          inputMode="numeric"
          min={5}
          max={120}
          step={5}
          value={draft.call.minutes}
          aria-invalid={!!err('call.minutes')}
          error={err('call.minutes')}
          onChange={(e) => update((d) => void (d.call.minutes = e.target.value === '' ? '' : Number(e.target.value)))}
        />
      </div>
      <Note>{t('agency.calls_note')}</Note>
    </AgencyCard>
  );
}

/**
 * «Кому AI-агент не відповідає»: the never-answer usernames and the reply delay (`engagement`), saved with the group;
 * then the contacts the team or the list decided about (`ContactLists`), which change at once, outside the Save.
 */
export function QuietCard({ draft, update, err }: CardProps) {
  const { t } = useT();
  const lines = draft.engagement?.neverAnswer ?? [];
  return (
    <AgencyCard title={t('agency.quiet_title')} description={t('agency.quiet_desc')}>
      <div>
        <Textarea
          id={fieldId('engagement.neverAnswer')}
          label={t('agency.never_answer')}
          placeholder={t('agency.never_answer_ph')}
          rows={5}
          value={lines.join('\n')}
          aria-invalid={!!err('engagement.neverAnswer')}
          error={err('engagement.neverAnswer')}
          onChange={(e) => update((d) => void (d.engagement = { ...(d.engagement ?? {}), neverAnswer: e.target.value.split('\n') }))}
        />
        <Hint>{t('agency.never_answer_hint')}</Hint>
      </div>
      <div className="max-w-xs">
        <Input
          id={fieldId('engagement.replyDelaySeconds')}
          label={t('agency.reply_delay')}
          placeholder={t('agency.reply_delay_ph')}
          type="number"
          inputMode="numeric"
          min={5}
          max={300}
          value={draft.engagement?.replyDelaySeconds ?? ''}
          aria-invalid={!!err('engagement.replyDelaySeconds')}
          error={err('engagement.replyDelaySeconds')}
          onChange={(e) =>
            update(
              (d) =>
                void (d.engagement = {
                  ...(d.engagement ?? {}),
                  replyDelaySeconds: e.target.value === '' ? '' : Number(e.target.value),
                }),
            )
          }
        />
        <Hint>{t('agency.reply_delay_hint')}</Hint>
      </div>
      <div className="max-w-xs">
        <Input
          id={fieldId('engagement.managerPauseHours')}
          label={t('agency.manager_pause')}
          placeholder={t('agency.manager_pause_ph')}
          type="number"
          inputMode="numeric"
          min={1}
          max={168}
          value={draft.engagement?.managerPauseHours ?? ''}
          aria-invalid={!!err('engagement.managerPauseHours')}
          error={err('engagement.managerPauseHours')}
          onChange={(e) =>
            update(
              (d) =>
                void (d.engagement = {
                  ...(d.engagement ?? {}),
                  managerPauseHours: e.target.value === '' ? '' : Number(e.target.value),
                }),
            )
          }
        />
        <Hint>{t('agency.manager_pause_hint')}</Hint>
      </div>
      <ContactLists />
    </AgencyCard>
  );
}
