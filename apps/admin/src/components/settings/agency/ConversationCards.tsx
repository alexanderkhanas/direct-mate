import { Info } from '../../icons';
import { Input } from '../../ui/Input';
import { cn } from '../../../lib/cn';
import { useT } from '../../../i18n';
import { DEFAULT_QUESTIONS_PER_MESSAGE, LEN, MAX, emptyLink, emptyQuestion, fieldId, moved } from './draft';
import { AddButton, AgencyCard, Check, CollapsibleItem, ErrorText, Hint, ItemControls, SuggestedNote, useOpenItems, type CardProps } from './parts';
import { useAgencyDraft } from './AgencyDraftProvider';
import { QuestionServices, questionServicesSummary } from './QuestionServices';

/**
 * «Що з’ясувати в клієнта»: the questions in order, one folded row each, and beside the title how many go in one
 * message (`style.questionsPerMessage`), the number the hint repeats.
 */
export function QuestionsCard({ draft, update, err, errUnder, superadmin, suggested }: CardProps) {
  const { t } = useT();
  const perMessage = draft.style.questionsPerMessage ?? DEFAULT_QUESTIONS_PER_MESSAGE;
  const perMessageError = err('style.questionsPerMessage');
  const items = useOpenItems(
    () => draft.qualification.filter((q) => !q.label.trim() && !q.ask.trim()).map((q) => q._cid),
    draft.qualification.filter((_, i) => errUnder(`qualification.${i}`)).map((q) => q._cid),
  );

  return (
    <AgencyCard
      title={t('agency.questions')}
      description={t('agency.questions_hint', { n: perMessage })}
      path="qualification"
      error={err('qualification')}
      aside={
        <div className="flex-none">
          <label className="flex items-center gap-2 text-xs text-gray-600">
            {t('agency.style_questions')}
            <select
              id={fieldId('style.questionsPerMessage')}
              value={perMessage}
              aria-invalid={!!perMessageError}
              onChange={(e) => update((d) => void (d.style.questionsPerMessage = Number(e.target.value)))}
              className={cn(
                'rounded-lg border bg-white py-1 pl-2.5 pr-7 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-gray-900',
                perMessageError ? 'border-red-500' : 'border-gray-300',
              )}
            >
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          {perMessageError && <ErrorText>{perMessageError}</ErrorText>}
        </div>
      }
    >
      <div className="space-y-2">
        {draft.qualification.map((q, i) => {
          const at = `qualification.${i}`;
          const meta = [q.required && t('agency.question_required_short'), questionServicesSummary(draft, i, t)].filter(Boolean).join(' · ');
          return (
            <CollapsibleItem
              key={q._cid}
              expanded={items.isOpen(q._cid)}
              onToggle={() => items.toggle(q._cid)}
              broken={!!errUnder(at)}
              suggested={!!suggested(q._cid)}
              index={i}
              title={q.label.trim() || t('agency.question_new')}
              meta={meta}
              error={err(at)}
              controls={
                <ItemControls
                  index={i}
                  count={draft.qualification.length}
                  onMove={(to) => update((d) => void (d.qualification = moved(d.qualification, i, to)))}
                  onRemove={() => update((d) => void d.qualification.splice(i, 1))}
                />
              }
            >
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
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
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <Check
                  checked={q.required}
                  onChange={(required) => update((d) => void (d.qualification[i].required = required))}
                  label={t('agency.question_required')}
                  title={t('agency.question_required_hint')}
                />
                {superadmin && q.key && <span className="text-xs text-gray-400">{t('agency.key', { key: q.key })}</span>}
              </div>
              <QuestionServices draft={draft} index={i} update={update} error={errUnder(`${at}.services`)} />
            </CollapsibleItem>
          );
        })}
        <Hint>
          {t('agency.question_label_hint')} {t('agency.question_required_hint')}
        </Hint>
      </div>
      <AddButton
        label={t('agency.question_add')}
        hidden={draft.qualification.length >= MAX.questions}
        onClick={() => {
          const question = emptyQuestion();
          items.add(question._cid);
          update((d) => void d.qualification.push(question));
        }}
      />
    </AgencyCard>
  );
}

/** A note about what isn't used yet. */
function Note({ children }: { children: string }) {
  return (
    <p className="flex items-start gap-2 rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-600">
      <Info className="mt-px h-4 w-4 flex-none text-gray-400" />
      <span>{children}</span>
    </p>
  );
}

/** «Дзвінки»: who the call is with and how long. The calendar's slot rules come with stage 4 and aren't shown. */
export function CallsCard({ draft, update, err }: CardProps) {
  const { t } = useT();
  // How the team offered a call in the Direct: no field takes it, so it is shown to go by.
  const fromDirect = useAgencyDraft().direct.draft?.call?.text;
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
      {fromDirect && <SuggestedNote>{t('agency.suggest_call', { text: fromDirect })}</SuggestedNote>}
      <Note>{t('agency.calls_note')}</Note>
    </AgencyCard>
  );
}

/** «Посилання й кейси»: the only links the agent shares. */
export function LinksCard({ draft, update, err, superadmin }: CardProps) {
  const { t } = useT();
  return (
    <AgencyCard title={t('agency.links')} description={t('agency.links_hint')} path="links" error={err('links')}>
      {draft.links.length > 0 && (
        <div className="space-y-3">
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
        </div>
      )}
      <AddButton label={t('agency.link_add')} hidden={draft.links.length >= MAX.links} onClick={() => update((d) => void d.links.push(emptyLink()))} />
    </AgencyCard>
  );
}
