import { Input } from '../../ui/Input';
import { Select } from '../../ui/Select';
import { Textarea } from '../../ui/Textarea';
import { useT } from '../../../i18n';
import {
  ALLOWABLE_RULES,
  DEFAULT_QUESTIONS_PER_MESSAGE,
  LEN,
  MAX,
  emptyCampaign,
  emptyLink,
  emptyNotOffered,
  emptyQuestion,
  fieldId,
  moved,
} from './draft';
import { AddButton, AgencyCard, Block, Check, ErrorText, Hint, ItemControls, TagInput, type CardProps } from './parts';
import { QuestionServices } from './QuestionServices';

/**
 * «Як AI-агент веде розмову»: the questions in order, what the agency doesn't do (and the partner to name), the
 * cities, campaign code words, links and cases, and the reply style.
 */
export function ConversationCard({ draft, update, err, errUnder, superadmin }: CardProps) {
  const { t } = useT();
  const perMessage = draft.style.questionsPerMessage ?? DEFAULT_QUESTIONS_PER_MESSAGE;

  return (
    <AgencyCard title={t('agency.conversation_title')} description={t('agency.conversation_desc')}>
      <Block title={t('agency.questions')} hint={t('agency.questions_hint', { n: perMessage })} path="qualification" error={err('qualification')}>
        {draft.qualification.map((q, i) => {
          const at = `qualification.${i}`;
          return (
            <div key={q._cid} className="space-y-3 rounded-lg border border-gray-200 p-3">
              {err(at) && <ErrorText>{err(at)}</ErrorText>}
              <div className="flex items-start gap-2">
                <span className="mt-8 w-5 flex-none text-right text-sm text-gray-400">{i + 1}.</span>
                <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                  <Input
                    id={fieldId(`${at}.label`)}
                    label={t('agency.question_label')}
                    placeholder={t('agency.question_label_ph')}
                    maxLength={LEN.label}
                    value={q.label}
                    aria-invalid={!!err(`${at}.label`)}
                    error={err(`${at}.label`)}
                    onChange={(e) => update((d) => void (d.qualification[i].label = e.target.value))}
                  />
                  <Input
                    id={fieldId(`${at}.ask`)}
                    label={t('agency.question_ask')}
                    placeholder={t('agency.question_ask_ph')}
                    maxLength={LEN.ask}
                    value={q.ask}
                    aria-invalid={!!err(`${at}.ask`)}
                    error={err(`${at}.ask`)}
                    onChange={(e) => update((d) => void (d.qualification[i].ask = e.target.value))}
                  />
                </div>
                <div className="pt-6">
                  <ItemControls
                    index={i}
                    count={draft.qualification.length}
                    onMove={(to) => update((d) => void (d.qualification = moved(d.qualification, i, to)))}
                    onRemove={() => update((d) => void d.qualification.splice(i, 1))}
                  />
                </div>
              </div>
              <div className="ml-7 flex flex-wrap items-center gap-x-4 gap-y-1">
                <Check
                  checked={q.required}
                  onChange={(required) => update((d) => void (d.qualification[i].required = required))}
                  label={t('agency.question_required')}
                  title={t('agency.question_required_hint')}
                />
                {superadmin && q.key && <span className="text-xs text-gray-400">{t('agency.key', { key: q.key })}</span>}
              </div>
              <QuestionServices draft={draft} index={i} update={update} error={errUnder(`${at}.services`)} />
            </div>
          );
        })}
        <Hint>
          {t('agency.question_label_hint')} {t('agency.question_required_hint')}
        </Hint>
        <AddButton
          label={t('agency.question_add')}
          hidden={draft.qualification.length >= MAX.questions}
          onClick={() => update((d) => void d.qualification.push(emptyQuestion()))}
        />
      </Block>

      <Block title={t('agency.not_offered')} hint={t('agency.not_offered_hint')} path="notOffered" error={err('notOffered')}>
        {draft.notOffered.map((item, i) => {
          const at = `notOffered.${i}`;
          return (
            <div key={item._cid} className="space-y-3 rounded-lg border border-gray-200 p-3">
              {err(at) && <ErrorText>{err(at)}</ErrorText>}
              <div className="flex items-start gap-2">
                <div className="flex-1">
                  <Input
                    id={fieldId(`${at}.what`)}
                    label={t('agency.not_offered_what')}
                    placeholder={t('agency.not_offered_what_ph')}
                    maxLength={LEN.what}
                    value={item.what}
                    aria-invalid={!!err(`${at}.what`)}
                    error={err(`${at}.what`)}
                    onChange={(e) => update((d) => void (d.notOffered[i].what = e.target.value))}
                  />
                </div>
                <div className="pt-6">
                  <ItemControls
                    index={i}
                    count={draft.notOffered.length}
                    onMove={(to) => update((d) => void (d.notOffered = moved(d.notOffered, i, to)))}
                    onRemove={() => update((d) => void d.notOffered.splice(i, 1))}
                  />
                </div>
              </div>
              <div>
                <Textarea
                  id={fieldId(`${at}.reply`)}
                  label={`${t('agency.not_offered_reply')} · ${t('agency.optional')}`}
                  rows={2}
                  maxLength={LEN.reply}
                  value={item.reply ?? ''}
                  error={err(`${at}.reply`)}
                  onChange={(e) => update((d) => void (d.notOffered[i].reply = e.target.value))}
                />
                <Hint>{t('agency.not_offered_reply_hint')}</Hint>
              </div>
              <Check
                checked={!!item.referral}
                onChange={(on) =>
                  update((d) => {
                    if (on) d.notOffered[i].referral = { name: '', url: '' };
                    else delete d.notOffered[i].referral;
                  })
                }
                label={t('agency.referral')}
              />
              {item.referral && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Input
                    id={fieldId(`${at}.referral.name`)}
                    label={t('agency.referral_name')}
                    maxLength={LEN.partner}
                    value={item.referral.name}
                    aria-invalid={!!err(`${at}.referral.name`)}
                    error={err(`${at}.referral.name`)}
                    onChange={(e) => update((d) => void (d.notOffered[i].referral!.name = e.target.value))}
                  />
                  <Input
                    id={fieldId(`${at}.referral.url`)}
                    label={t('agency.referral_url')}
                    placeholder="https://"
                    maxLength={LEN.url}
                    value={item.referral.url}
                    aria-invalid={!!err(`${at}.referral.url`)}
                    error={err(`${at}.referral.url`) ?? err(`${at}.referral`)}
                    onChange={(e) => update((d) => void (d.notOffered[i].referral!.url = e.target.value))}
                  />
                </div>
              )}
            </div>
          );
        })}
        <AddButton
          label={t('agency.not_offered_add')}
          hidden={draft.notOffered.length >= MAX.notOffered}
          onClick={() => update((d) => void d.notOffered.push(emptyNotOffered()))}
        />
      </Block>

      <TagInput
        id={fieldId('cities')}
        label={t('agency.cities')}
        hint={t('agency.cities_hint')}
        values={draft.cities}
        max={MAX.cities}
        maxLength={LEN.city}
        error={errUnder('cities')}
        onChange={(cities) => update((d) => void (d.cities = cities))}
      />

      <Block title={t('agency.campaigns')} hint={t('agency.campaigns_hint')} path="campaigns" error={err('campaigns')}>
        {draft.campaigns.map((campaign, i) => {
          const at = `campaigns.${i}`;
          return (
            <div key={campaign._cid} className="space-y-3 rounded-lg border border-gray-200 p-3">
              {err(at) && <ErrorText>{err(at)}</ErrorText>}
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <TagInput
                    id={fieldId(`${at}.keywords`)}
                    label={t('agency.campaign_keywords')}
                    values={campaign.keywords}
                    max={MAX.keywords}
                    maxLength={LEN.keyword}
                    error={errUnder(`${at}.keywords`)}
                    onChange={(keywords) => update((d) => void (d.campaigns[i].keywords = keywords))}
                  />
                </div>
                <div className="pt-6">
                  <ItemControls
                    index={i}
                    count={draft.campaigns.length}
                    onMove={(to) => update((d) => void (d.campaigns = moved(d.campaigns, i, to)))}
                    onRemove={() => update((d) => void d.campaigns.splice(i, 1))}
                  />
                </div>
              </div>
              <Textarea
                id={fieldId(`${at}.instruction`)}
                label={t('agency.campaign_instruction')}
                rows={2}
                maxLength={LEN.instruction}
                value={campaign.instruction}
                aria-invalid={!!err(`${at}.instruction`)}
                error={err(`${at}.instruction`)}
                onChange={(e) => update((d) => void (d.campaigns[i].instruction = e.target.value))}
              />
            </div>
          );
        })}
        <AddButton
          label={t('agency.campaign_add')}
          hidden={draft.campaigns.length >= MAX.campaigns}
          onClick={() => update((d) => void d.campaigns.push(emptyCampaign()))}
        />
      </Block>

      <Block title={t('agency.links')} hint={t('agency.links_hint')} path="links" error={err('links')}>
        {draft.links.map((link, i) => {
          const at = `links.${i}`;
          return (
            <div key={link._cid}>
              {err(at) && <ErrorText>{err(at)}</ErrorText>}
              <div className="flex items-start gap-2">
                <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                  <Input
                    id={fieldId(`${at}.title`)}
                    label={t('agency.link_title')}
                    placeholder={t('agency.link_title_ph')}
                    maxLength={LEN.linkTitle}
                    value={link.title}
                    aria-invalid={!!err(`${at}.title`)}
                    error={err(`${at}.title`)}
                    onChange={(e) => update((d) => void (d.links[i].title = e.target.value))}
                  />
                  <Input
                    id={fieldId(`${at}.url`)}
                    label={t('agency.link_url')}
                    placeholder="https://"
                    maxLength={LEN.url}
                    value={link.url}
                    aria-invalid={!!err(`${at}.url`)}
                    error={err(`${at}.url`)}
                    onChange={(e) => update((d) => void (d.links[i].url = e.target.value))}
                  />
                </div>
                <div className="pt-6">
                  <ItemControls
                    index={i}
                    count={draft.links.length}
                    onMove={(to) => update((d) => void (d.links = moved(d.links, i, to)))}
                    onRemove={() => update((d) => void d.links.splice(i, 1))}
                  />
                </div>
              </div>
              {superadmin && link.key && <p className="mt-1 text-xs text-gray-400">{t('agency.key', { key: link.key })}</p>}
            </div>
          );
        })}
        <AddButton label={t('agency.link_add')} hidden={draft.links.length >= MAX.links} onClick={() => update((d) => void d.links.push(emptyLink()))} />
      </Block>

      <Block title={t('agency.style')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Select
            id={fieldId('style.questionsPerMessage')}
            label={t('agency.style_questions')}
            value={perMessage}
            error={err('style.questionsPerMessage')}
            onChange={(e) => update((d) => void (d.style.questionsPerMessage = Number(e.target.value)))}
          >
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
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
        <div id={fieldId('style.allowRules')} className="space-y-1.5 pt-1">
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
      </Block>
    </AgencyCard>
  );
}
