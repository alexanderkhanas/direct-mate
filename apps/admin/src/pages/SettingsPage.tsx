import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { TenantSettings } from '../types';
import { LoadError } from '../components/ui/LoadError';
import { LoadingState } from '../components/ui/Spinner';
import { useT } from '../i18n';
import {
  BrandToneSection,
  BusinessHoursSection,
  CheckoutFieldsSection,
  ExamplesSection,
  KnowledgeSection,
  SizingSection,
} from '../components/settings/StoreSettingsSections';
import { DeleteAccountSection, DirectPermissionsSection, OperatingModeSection } from '../components/settings/GeneralSections';
import { SubscriptionSection } from '../components/settings/SubscriptionSection';
import { SecuritySection } from '../components/settings/SecuritySection';
import { AgencySettingsPage } from '../components/settings/agency/AgencySettingsPage';
import { useAgentProfile, useStoreConfig } from '../lib/agentProfile';

/**
 * `/settings`. A shop's settings are one column; an agency store's are sections with their own addresses
 * (`/settings/:section`, `AgencySettingsPage`). A shop ignores the section in the address.
 *
 * The forms open only once the settings and the store config are here: a form without them starts empty, and its Save
 * would erase what the store has.
 */
export default function SettingsPage() {
  const { t } = useT();
  const settings = useQuery<TenantSettings>({
    queryKey: ['settings'],
    queryFn: () => api.get('/settings').then((r) => r.data),
  });
  // Which settings the store has: an agency's own, or the shop's.
  const config = useStoreConfig();
  const profile = useAgentProfile();

  const data = settings.data;
  const failed = [settings, config].filter((query) => query.isError && !query.data);
  if (failed.length > 0) return <LoadError onRetry={() => failed.forEach((query) => void query.refetch())} />;
  if (!data || !profile) return <LoadingState />;
  if (profile === 'agency') return <AgencySettingsPage settings={data} />;

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">{t('settings.title')}</h1>
        <p className="text-sm text-gray-500 mt-1">{t('settings_ext.configure_subtitle')}</p>
      </div>
      <OperatingModeSection />
      <DirectPermissionsSection />
      <BrandToneSection settings={data} />
      <KnowledgeSection />
      <BusinessHoursSection settings={data} />
      <CheckoutFieldsSection />
      <SizingSection />
      <ExamplesSection />
      <SubscriptionSection />
      <SecuritySection />
      <DeleteAccountSection />
    </div>
  );
}
