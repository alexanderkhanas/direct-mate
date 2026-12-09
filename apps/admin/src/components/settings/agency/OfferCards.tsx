import { Input } from '../../ui/Input';
import { Textarea } from '../../ui/Textarea';
import { useT } from '../../../i18n';
import { LEN, MAX, emptyCampaign, emptyNotOffered, fieldId, moved } from './draft';
import { AddButton, AgencyCard, Check, CollapsibleItem, Hint, ItemControls, TagInput, useOpenItems, type CardProps } from './parts';

/** «Акції за кодовим словом»: one folded row per campaign, its code words and what it offers. */
export function CampaignsCard({ draft, update, err, errUnder }: CardProps) {
  const { t } = useT();
  const items = useOpenItems(
    () => draft.campaigns.filter((c) => c.keywords.length === 0).map((c) => c._cid),
    draft.campaigns.filter((_, i) => errUnder(`campaigns.${i}`)).map((c) => c._cid),
  );
  return (
    <AgencyCard title={t('agency.campaigns')} description={t('agency.campaigns_hint')} path="campaigns" error={err('campaigns')}>
      <div className="space-y-2">
        {draft.campaigns.map((campaign, i) => {
          const at = `campaigns.${i}`;
          return (
            <CollapsibleItem
              key={campaign._cid}
              expanded={items.isOpen(campaign._cid)}
              onToggle={() => items.toggle(campaign._cid)}
              broken={!!errUnder(at)}
              title={campaign.keywords.join(', ') || t('agency.campaign_new')}
              meta={campaign.instruction.trim()}
              error={err(at)}
              controls={
                <ItemControls
                  index={i}
                  count={draft.campaigns.length}
                  onMove={(to) => update((d) => void (d.campaigns = moved(d.campaigns, i, to)))}
                  onRemove={() => update((d) => void d.campaigns.splice(i, 1))}
                />
              }
            >
              <TagInput
                id={fieldId(`${at}.keywords`)}
                label={t('agency.campaign_keywords')}
                values={campaign.keywords}
                max={MAX.keywords}
                maxLength={LEN.keyword}
                error={errUnder(`${at}.keywords`)}
                onChange={(keywords) => update((d) => void (d.campaigns[i].keywords = keywords))}
              />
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
            </CollapsibleItem>
          );
        })}
      </div>
      <AddButton
        label={t('agency.campaign_add')}
        hidden={draft.campaigns.length >= MAX.campaigns}
        onClick={() => {
          const campaign = emptyCampaign();
          items.add(campaign._cid);
          update((d) => void d.campaigns.push(campaign));
        }}
      />
    </AgencyCard>
  );
}

/** «Чого агенція не робить»: one folded row per item, what to reply and the partner to name. */
export function NotOfferedCard({ draft, update, err, errUnder, suggested }: CardProps) {
  const { t } = useT();
  const items = useOpenItems(
    () => draft.notOffered.filter((n) => !n.what.trim()).map((n) => n._cid),
    draft.notOffered.filter((_, i) => errUnder(`notOffered.${i}`)).map((n) => n._cid),
  );
  return (
    <AgencyCard title={t('agency.not_offered')} description={t('agency.not_offered_hint')} path="notOffered" error={err('notOffered')}>
      <div className="space-y-2">
        {draft.notOffered.map((item, i) => {
          const at = `notOffered.${i}`;
          const partner = item.referral?.name.trim();
          return (
            <CollapsibleItem
              key={item._cid}
              expanded={items.isOpen(item._cid)}
              onToggle={() => items.toggle(item._cid)}
              broken={!!errUnder(at)}
              suggested={!!suggested(item._cid)}
              title={item.what.trim() || t('agency.not_offered_new')}
              meta={partner ? t('agency.not_offered_refers', { name: partner }) : ''}
              error={err(at)}
              controls={
                <ItemControls
                  index={i}
                  count={draft.notOffered.length}
                  onMove={(to) => update((d) => void (d.notOffered = moved(d.notOffered, i, to)))}
                  onRemove={() => update((d) => void d.notOffered.splice(i, 1))}
                />
              }
            >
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
            </CollapsibleItem>
          );
        })}
      </div>
      <AddButton
        label={t('agency.not_offered_add')}
        hidden={draft.notOffered.length >= MAX.notOffered}
        onClick={() => {
          const item = emptyNotOffered();
          items.add(item._cid);
          update((d) => void d.notOffered.push(item));
        }}
      />
    </AgencyCard>
  );
}

/** «Міста, де знімаєте»: at least one. */
export function CitiesCard({ draft, update, errUnder }: CardProps) {
  const { t } = useT();
  return (
    <AgencyCard title={t('agency.cities')} description={t('agency.cities_desc')}>
      <TagInput
        id={fieldId('cities')}
        label={t('agency.cities')}
        hideLabel
        hint={t('agency.cities_hint')}
        values={draft.cities}
        max={MAX.cities}
        maxLength={LEN.city}
        error={errUnder('cities')}
        onChange={(cities) => update((d) => void (d.cities = cities))}
      />
    </AgencyCard>
  );
}
