import { Input } from '../../ui/Input';
import { Textarea } from '../../ui/Textarea';
import { useT } from '../../../i18n';
import { LEN, fieldId } from './draft';
import { AgencyCard, Hint, SuggestedNote, type CardProps } from './parts';
import { ContactLists } from './ContactLists';

/**
 * «Кому AI-агент не відповідає»: the never-answer usernames (`engagement.neverAnswer`), saved with the agency settings;
 * then the contacts the team or the list decided about (`ContactLists`), which change at once, outside the Save. The
 * card keeps this title: the team's Telegram messages name it.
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
      <ContactLists />
    </AgencyCard>
  );
}

/** «Кандидати і підрядники»: the form link (optional) and the two fixed replies. */
export function HiringCard({ draft, update, err, suggested }: CardProps) {
  const { t } = useT();
  return (
    <AgencyCard title={t('agency.hiring_title')} description={t('agency.hiring_desc')}>
      <div>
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
        <Hint>{t('agency.hiring_form_hint')}</Hint>
      </div>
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
      {suggested('hiring.reply') && <SuggestedNote />}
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
      {suggested('vendor.reply') && <SuggestedNote />}
    </AgencyCard>
  );
}
