import { Input } from '../../ui/Input';
import { Textarea } from '../../ui/Textarea';
import { useT } from '../../../i18n';
import { LEN, MAX, emptyService, fieldId, firstLine, isReadyService, moved, type ServiceDraft } from './draft';
import { AddButton, AgencyCard, CollapsibleItem, ErrorText, Hint, ItemControls, SuggestedNote, TagInput, useOpenItems, type CardProps } from './parts';

/**
 * «Послуги»: one collapsible item per service, with its other names, prices (one text), summary and «що входить». A
 * service without prices or a summary saves as a draft («Чернетка»), which the AI agent doesn't offer.
 */
export function ServicesCard({ draft, update, err, errUnder, superadmin, suggested }: CardProps) {
  const { t } = useT();
  // New and nameless services start open, and a service with an error is open. One without prices or «Коротко» saves as
  // a draft, marked in its row: the AI agent leaves it out until both are written.
  const items = useOpenItems(
    () => draft.services.filter((s) => !s.title.trim()).map((s) => s._cid),
    draft.services.filter((_, i) => errUnder(`services.${i}`)).map((s) => s._cid),
  );
  const noneReady = draft.services.length > 0 && !draft.services.some(isReadyService);
  const set = (i: number, patch: Partial<ServiceDraft>) => update((d) => void Object.assign(d.services[i], patch));

  return (
    <AgencyCard title={t('agency.services_title')} description={t('agency.services_desc')}>
      <div id={fieldId('services')} className="space-y-2">
        {draft.services.map((service, i) => {
          const path = `services.${i}`;
          const fromDirect = suggested(service._cid);
          return (
            <CollapsibleItem
              key={service._cid}
              expanded={items.isOpen(service._cid)}
              onToggle={() => items.toggle(service._cid)}
              broken={!!errUnder(path)}
              suggested={!!fromDirect}
              draft={!!service.title.trim() && !isReadyService(service)}
              title={service.title.trim() || t('agency.service_new')}
              meta={firstLine(service.prices)}
              badge={
                superadmin &&
                service.key && <span className="hidden flex-none text-xs text-gray-400 sm:inline">{t('agency.key', { key: service.key })}</span>
              }
              error={err(path)}
              controls={
                <ItemControls
                  index={i}
                  count={draft.services.length}
                  onMove={(to) => update((d) => void (d.services = moved(d.services, i, to)))}
                  onRemove={() =>
                    update((d) => {
                      const [removed] = d.services.splice(i, 1);
                      // A question tied to the removed service no longer names it.
                      if (removed?.key) {
                        for (const q of d.qualification) if (q.services) q.services = q.services.filter((k) => k !== removed.key);
                      }
                    })
                  }
                />
              }
            >
              {!isReadyService(service) && (
                <p className="rounded-md bg-gray-50 px-3 py-2 text-xs text-gray-600">{t('agency.service_draft_note')}</p>
              )}
              <Input
                id={fieldId(`${path}.title`)}
                label={t('agency.service_title')}
                placeholder={t('agency.service_title_ph')}
                maxLength={LEN.serviceTitle}
                value={service.title}
                aria-invalid={!!err(`${path}.title`)}
                error={err(`${path}.title`)}
                onChange={(e) => set(i, { title: e.target.value })}
              />
              <TagInput
                id={fieldId(`${path}.aliases`)}
                label={t('agency.service_aliases')}
                hint={t('agency.service_aliases_hint')}
                values={service.aliases}
                max={MAX.aliases}
                maxLength={LEN.alias}
                error={errUnder(`${path}.aliases`)}
                onChange={(aliases) => set(i, { aliases })}
              />
              <div>
                <Textarea
                  id={fieldId(`${path}.prices`)}
                  label={t('agency.service_prices')}
                  placeholder={t('agency.service_prices_ph')}
                  rows={Math.min(Math.max(service.prices.split('\n').length + 1, 2), 8)}
                  maxLength={LEN.prices}
                  value={service.prices}
                  aria-invalid={!!err(`${path}.prices`)}
                  error={err(`${path}.prices`)}
                  onChange={(e) => set(i, { prices: e.target.value })}
                />
                {fromDirect && (
                  <SuggestedNote>
                    {fromDirect.quotes?.length ? t('agency.suggest_quotes', { prices: fromDirect.quotes.join('; ') }) : t('agency.suggest_no_quotes')}
                  </SuggestedNote>
                )}
                <Hint>{t('agency.service_prices_hint')}</Hint>
              </div>
              <div>
                <Textarea
                  id={fieldId(`${path}.summary`)}
                  label={t('agency.service_summary')}
                  rows={2}
                  maxLength={LEN.summary}
                  value={service.summary}
                  aria-invalid={!!err(`${path}.summary`)}
                  error={err(`${path}.summary`)}
                  onChange={(e) => set(i, { summary: e.target.value })}
                />
                {fromDirect && !service.summary.trim() && !err(`${path}.summary`) && (
                  <SuggestedNote>{t('agency.suggest_no_summary')}</SuggestedNote>
                )}
                <Hint>{t('agency.service_summary_hint')}</Hint>
              </div>
              <div>
                <Textarea
                  id={fieldId(`${path}.includesText`)}
                  label={`${t('agency.service_includes')} · ${t('agency.optional')}`}
                  rows={6}
                  maxLength={LEN.includesText}
                  value={service.includesText ?? ''}
                  error={err(`${path}.includesText`)}
                  onChange={(e) => set(i, { includesText: e.target.value })}
                />
                {!fromDirect && suggested(`includes:${service._cid}`) && <SuggestedNote />}
                <div className="flex items-start justify-between gap-3">
                  <Hint>{t('agency.service_includes_hint')}</Hint>
                  <span className="mt-1 flex-none text-xs text-gray-400">
                    {(service.includesText ?? '').length}/{LEN.includesText}
                  </span>
                </div>
              </div>
            </CollapsibleItem>
          );
        })}
        {err('services') && <ErrorText>{err('services')}</ErrorText>}
        {noneReady && <p className="text-xs text-amber-700">{t('agency.services_none_ready')}</p>}
      </div>
      {draft.services.length >= MAX.services && <Hint>{t('agency.service_limit', { max: MAX.services })}</Hint>}
      <AddButton
        label={t('agency.service_add')}
        hidden={draft.services.length >= MAX.services}
        onClick={() => {
          const service = emptyService();
          items.add(service._cid);
          update((d) => void d.services.push(service));
        }}
      />
    </AgencyCard>
  );
}
