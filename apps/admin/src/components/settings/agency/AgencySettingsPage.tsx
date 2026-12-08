import { useEffect, useMemo, useRef } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../../lib/api';
import { cn } from '../../../lib/cn';
import { useT } from '../../../i18n';
import { useTenantContext } from '../../../contexts/TenantContext';
import type { TenantSettings } from '../../../types';
import { BrandToneSection, BusinessHoursSection, ExamplesSection } from '../StoreSettingsSections';
import { DeleteAccountSection, DirectPermissionsSection, OperatingModeSection, SubscriptionSection } from '../GeneralSections';
import { SecuritySection } from '../SecuritySection';
import { AgencyDraftProvider, useAgencyDraft } from './AgencyDraftProvider';
import { AgencyBanners, AgencySaveBar, AgencyTestChat, TryAgentButton } from './AgencyChrome';
import { ServicesCard } from './ServicesCard';
import { CampaignsCard, CitiesCard, NotOfferedCard } from './OfferCards';
import { CallsCard, LinksCard, QuestionsCard } from './ConversationCards';
import { AnnounceAiCard, ManagerPauseCard, ReplyDelayCard, StyleCard } from './ReplyCards';
import { HiringCard, QuietCard } from './ContactCards';
import { AgencyNotesCard, HandoffLineCard, WelcomeLineCard } from './StoreTextCards';
import { DirectSuggestions, DirectTargetsProvider } from './DirectSuggestions';
import { SECTION_IDS, SECTION_PATHS, resolveSection, sectionOf, type SectionId } from './sections';

/**
 * An agency store's Settings: sections (`sections.ts`) with a menu beside them (a row of tabs below `xl`), one section
 * on screen at a time. Every section stays mounted and the others are hidden, so text typed in a card with its own
 * Save survives a switch, and the agency settings' fields stay in the page for the error search. The agency settings
 * are one draft whatever section their cards are in, saved by one bar under the open section.
 */
export function AgencySettingsPage({ settings }: { settings: TenantSettings }) {
  const { selectedTenantId } = useTenantContext();
  return (
    <AgencyDraftProvider key={selectedTenantId ?? 'own'}>
      <DirectTargetsProvider>
        <SectionsPage settings={settings} />
      </DirectTargetsProvider>
    </AgencyDraftProvider>
  );
}

type OperatingMode = 'learning' | 'active' | 'paused';

interface MenuItem {
  id: SectionId;
  title: string;
  /** Beside the title: the mode, a count. */
  meta?: string;
  metaLabel?: string;
  error: boolean;
  changed: boolean;
}

function SectionsPage({ settings }: { settings: TenantSettings }) {
  const { t } = useT();
  const params = useParams<{ section?: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const section = resolveSection(params.section, location);
  const agency = useAgencyDraft();
  const { draft } = agency.card;
  // The key the mode card reads and refreshes.
  const { data: engine } = useQuery<{ operatingMode?: OperatingMode }>({
    queryKey: ['engine-config'],
    queryFn: () => api.get('/engine/config').then((r) => r.data),
  });

  const rootRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const panels = useRef<Partial<Record<SectionId, HTMLDivElement | null>>>({});

  // Sections holding a field with an error (one on screen: the rest go to the bar) or an unsaved change.
  const withErrors = useMemo(() => {
    const ids = new Set<SectionId>();
    for (const path of Object.keys(agency.errors)) {
      const id = agency.known.has(path) ? sectionOf(path) : null;
      if (id) ids.add(id);
    }
    return ids;
  }, [agency.errors, agency.known]);
  const withChanges = agency.dirty ? SECTION_IDS.filter((id) => SECTION_PATHS[id].some(agency.changedAt)) : [];

  // «Показати», or a save with errors: open the section with the first error (the open one if it has any), then scroll
  // to the field once it is on screen. A switch by hand starts the section from the top.
  const revealed = useRef(agency.revealTick);
  const shown = useRef(section);
  useEffect(() => {
    if (agency.revealTick !== revealed.current) {
      const target = withErrors.has(section) ? section : SECTION_IDS.find((id) => withErrors.has(id));
      if (target && target !== section) {
        navigate(`/settings/${target}`);
        return; // runs again with that section on screen
      }
      revealed.current = agency.revealTick;
      shown.current = section;
      const field = panels.current[section]?.querySelector<HTMLElement>('[aria-invalid="true"], [data-agency-error="true"]');
      field?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement) {
        field.focus({ preventScroll: true });
      }
      return;
    }
    if (shown.current !== section) {
      shown.current = section;
      rootRef.current?.closest('main')?.scrollTo({ top: 0 });
    }
  }, [agency.revealTick, section, withErrors, navigate]);

  // Below xl: keep the open section's tab in view.
  useEffect(() => {
    const strip = tabsRef.current;
    const tab = strip?.querySelector<HTMLElement>('[aria-current="page"]');
    if (strip && tab && strip.scrollWidth > strip.clientWidth) strip.scrollTo({ left: tab.offsetLeft - 16, behavior: 'smooth' });
  }, [section]);

  const mode = engine?.operatingMode;
  const items: MenuItem[] = SECTION_IDS.map((id) => {
    const item: MenuItem = { id, title: t(`agency.sections.${id}.title`), error: withErrors.has(id), changed: withChanges.includes(id) };
    if (id === 'launch' && mode) item.meta = t(`agency.sections.mode_${mode}`);
    if (id === 'services') {
      item.meta = String(draft.services.length);
      item.metaLabel = t('agency.sections.services_count', { n: draft.services.length });
    }
    if (id === 'conversation') {
      item.meta = String(draft.qualification.length);
      item.metaLabel = t('agency.sections.questions_count', { n: draft.qualification.length });
    }
    return item;
  });

  return (
    <div ref={rootRef} className="max-w-[56rem]">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">{t('settings.title')}</h1>
          <p className="text-sm text-gray-500 mt-1">{t('settings_ext.configure_subtitle')}</p>
        </div>
        <TryAgentButton />
      </div>

      <div className="xl:flex xl:items-start xl:gap-8">
        <nav aria-label={t('agency.sections.nav_label')} className="sticky top-6 hidden w-48 flex-none self-start xl:block">
          <ul className="space-y-0.5">
            {items.map((item) => (
              <li key={item.id}>
                {item.id === 'account' && <div className="mx-3 my-2 border-t border-gray-200" />}
                <MenuLink item={item} active={item.id === section} />
              </li>
            ))}
          </ul>
        </nav>

        <div className="min-w-0 max-w-2xl flex-1 space-y-6">
          <div ref={tabsRef} className="relative -mx-4 overflow-x-auto px-4 [scrollbar-width:none] md:mx-0 md:px-0 xl:hidden">
            <nav aria-label={t('agency.sections.nav_label')} className="flex w-max gap-1 rounded-lg bg-gray-100 p-1">
              {items.map((item) => (
                <TabLink key={item.id} item={item} active={item.id === section} />
              ))}
            </nav>
          </div>

          <AgencyBanners />

          {SECTION_IDS.map((id) => (
            <div
              key={id}
              ref={(el) => {
                panels.current[id] = el;
              }}
              hidden={id !== section}
            >
              <section aria-labelledby={`settings-section-${id}`} className="space-y-6">
                <div>
                  <h2 id={`settings-section-${id}`} className="text-lg font-semibold text-gray-900">
                    {t(`agency.sections.${id}.title`)}
                  </h2>
                  <p className="mt-0.5 text-sm text-gray-500">{t(`agency.sections.${id}.desc`)}</p>
                </div>
                <SectionCards id={id} settings={settings} />
              </section>
            </div>
          ))}

          <AgencySaveBar changed={withChanges.map((id) => t(`agency.sections.${id}.title`))} />
        </div>
      </div>

      <AgencyTestChat />
    </div>
  );
}

/** Red: a field here has an error; amber: an unsaved change here. Told to screen readers in words. */
function Marker({ item, className }: { item: MenuItem; className?: string }) {
  const { t } = useT();
  const label = item.error ? t('agency.sections.has_errors') : item.changed ? t('agency.sections.unsaved') : null;
  return (
    <>
      <span
        aria-hidden
        title={label ?? undefined}
        className={cn('flex-none rounded-full', item.error ? 'bg-red-500' : item.changed ? 'bg-amber-400' : 'bg-transparent', className)}
      />
      {label && <span className="sr-only">, {label}</span>}
    </>
  );
}

function MenuLink({ item, active }: { item: MenuItem; active: boolean }) {
  return (
    <Link
      to={`/settings/${item.id}`}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex items-center gap-2 rounded-lg px-3 py-2 text-sm transition-colors',
        active ? 'bg-white font-medium text-gray-900 shadow-sm ring-1 ring-gray-200' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900',
      )}
    >
      <span className="min-w-0 flex-1 truncate">{item.title}</span>
      {item.meta && (
        <span className="flex-none text-xs font-normal text-gray-400" title={item.metaLabel}>
          {item.meta}
        </span>
      )}
      <Marker item={item} className="h-2 w-2" />
    </Link>
  );
}

function TabLink({ item, active }: { item: MenuItem; active: boolean }) {
  return (
    <Link
      to={`/settings/${item.id}`}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
        active ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700',
      )}
    >
      {item.title}
      {(item.error || item.changed) && <Marker item={item} className="h-1.5 w-1.5" />}
    </Link>
  );
}

/**
 * The cards of a section. The agency settings' cards share one draft; the others save on their own or at once.
 * «З вашого Direct» (the draft from the read of the Direct) opens the sections whose fields it fills.
 */
function SectionCards({ id, settings }: { id: SectionId; settings: TenantSettings }) {
  const { card } = useAgencyDraft();
  switch (id) {
    case 'launch':
      return (
        <>
          <OperatingModeSection agency />
          <DirectPermissionsSection />
        </>
      );
    case 'services':
      return (
        <>
          <DirectSuggestions section="services" />
          <ServicesCard {...card} />
          <CampaignsCard {...card} />
          <NotOfferedCard {...card} />
          <CitiesCard {...card} />
        </>
      );
    case 'conversation':
      return (
        <>
          <DirectSuggestions section="conversation" />
          <QuestionsCard {...card} />
          <CallsCard {...card} />
          <LinksCard {...card} />
          <ReplyDelayCard {...card} />
        </>
      );
    case 'knowledge':
      return (
        <>
          <DirectSuggestions section="knowledge" />
          <AgencyNotesCard />
          <BrandToneSection settings={settings} />
          <StyleCard {...card} />
          <ExamplesSection />
          <AnnounceAiCard {...card} />
          <WelcomeLineCard notSent={card.draft.style.announceAi === false} />
        </>
      );
    case 'contacts':
      return (
        <>
          <DirectSuggestions section="contacts" />
          <QuietCard {...card} />
          <HiringCard {...card} />
        </>
      );
    case 'team':
      return (
        <>
          <BusinessHoursSection settings={settings} />
          <HandoffLineCard />
          <ManagerPauseCard {...card} />
        </>
      );
    case 'account':
      return (
        <>
          <SubscriptionSection />
          <SecuritySection />
          <DeleteAccountSection />
        </>
      );
  }
}
