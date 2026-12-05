import { Input } from '../../ui/Input';
import { Textarea } from '../../ui/Textarea';
import { useT } from '../../../i18n';
import { LEN, MAX, emptyPackage, emptyService, fieldId, moved, priceText, type ServiceDraft } from './draft';
import { AddButton, AgencyCard, CollapsibleItem, ErrorText, Hint, ItemControls, PriceRows, TagInput, useOpenItems, type CardProps } from './parts';

/** «Послуги»: one collapsible item per service, with its other names, prices, summary, «що входить» and packages. */
export function ServicesCard({ draft, update, err, errUnder, superadmin }: CardProps) {
  const { t } = useT();
  // New and nameless services start open; a service with an error is open.
  const items = useOpenItems(
    () => draft.services.filter((s) => !s.title.trim()).map((s) => s._cid),
    draft.services.filter((_, i) => errUnder(`services.${i}`)).map((s) => s._cid),
  );
  const set = (i: number, patch: Partial<ServiceDraft>) => update((d) => void Object.assign(d.services[i], patch));

  return (
    <AgencyCard title={t('agency.services_title')} description={t('agency.services_desc')}>
      <div id={fieldId('services')} className="space-y-2">
        {draft.services.map((service, i) => {
          const path = `services.${i}`;
          return (
            <CollapsibleItem
              key={service._cid}
              expanded={items.isOpen(service._cid)}
              onToggle={() => items.toggle(service._cid)}
              broken={!!errUnder(path)}
              title={service.title.trim() || t('agency.service_new')}
              meta={service.prices[0] ? priceText(service.prices[0]) : ''}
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
                <p className="text-sm font-medium text-gray-700 mb-1">{t('agency.service_prices')}</p>
                <PriceRows path={`${path}.prices`} prices={service.prices} max={MAX.prices} err={err} onChange={(prices) => set(i, { prices })} />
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
                <div className="flex items-start justify-between gap-3">
                  <Hint>{t('agency.service_includes_hint')}</Hint>
                  <span className="mt-1 flex-none text-xs text-gray-400">
                    {(service.includesText ?? '').length}/{LEN.includesText}
                  </span>
                </div>
              </div>
              <Packages service={service} path={path} index={i} update={update} err={err} />
            </CollapsibleItem>
          );
        })}
        {err('services') && <ErrorText>{err('services')}</ErrorText>}
      </div>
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

/** A service's packages: name, 1–3 prices, what is included. */
function Packages({
  service,
  path,
  index,
  update,
  err,
}: {
  service: ServiceDraft;
  path: string;
  index: number;
  update: CardProps['update'];
  err: CardProps['err'];
}) {
  const { t } = useT();
  const packages = service.packages ?? [];
  const edit = (fn: (list: NonNullable<ServiceDraft['packages']>) => void) =>
    update((d) => {
      const list = d.services[index].packages ?? [];
      fn(list);
      d.services[index].packages = list;
    });
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium text-gray-700">
        {t('agency.packages')} <span className="font-normal text-gray-400">· {t('agency.optional')}</span>
      </p>
      {packages.map((pkg, k) => {
        const at = `${path}.packages.${k}`;
        return (
          <div key={pkg._cid} className="space-y-3 rounded-lg bg-gray-50 p-3">
            {err(at) && <ErrorText>{err(at)}</ErrorText>}
            <div className="flex items-start gap-2">
              <div className="flex-1">
                <Input
                  id={fieldId(`${at}.title`)}
                  label={t('agency.package_title')}
                  maxLength={LEN.packageTitle}
                  value={pkg.title}
                  aria-invalid={!!err(`${at}.title`)}
                  error={err(`${at}.title`)}
                  onChange={(e) => edit((list) => void (list[k].title = e.target.value))}
                />
              </div>
              <div className="pt-6">
                <ItemControls
                  index={k}
                  count={packages.length}
                  onMove={(to) => edit((list) => list.splice(0, list.length, ...moved(list, k, to)))}
                  onRemove={() => edit((list) => void list.splice(k, 1))}
                />
              </div>
            </div>
            <PriceRows
              path={`${at}.prices`}
              prices={pkg.prices}
              max={MAX.packagePrices}
              err={err}
              onChange={(prices) => edit((list) => void (list[k].prices = prices))}
            />
            <Textarea
              id={fieldId(`${at}.includes`)}
              label={`${t('agency.package_includes')} · ${t('agency.optional')}`}
              rows={2}
              maxLength={LEN.packageIncludes}
              value={pkg.includes ?? ''}
              error={err(`${at}.includes`)}
              onChange={(e) => edit((list) => void (list[k].includes = e.target.value))}
            />
          </div>
        );
      })}
      <AddButton label={t('agency.package_add')} hidden={packages.length >= MAX.packages} onClick={() => edit((list) => void list.push(emptyPackage()))} />
    </div>
  );
}
