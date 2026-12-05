import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { TenantSettings } from '../types';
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
import { DeleteAccountSection, DirectPermissionsSection, OperatingModeSection, SubscriptionSection } from '../components/settings/GeneralSections';
import { SecuritySection } from '../components/settings/SecuritySection';
import { AgencySettingsPage } from '../components/settings/agency/AgencySettingsPage';
import { useAgentProfile } from '../lib/agentProfile';

/**
 * `/settings`. A shop's settings are one column; an agency store's are sections with their own addresses
 * (`/settings/:section`, `AgencySettingsPage`). A shop ignores the section in the address.
 */
export default function SettingsPage() {
  const { t } = useT();
  const { data, isLoading } = useQuery<TenantSettings>({
    queryKey: ['settings'],
    queryFn: () => api.get('/settings').then((r) => r.data),
  });
  // Which settings the store has: an agency's own, or the shop's.
  const profile = useAgentProfile();

  if (isLoading || !profile) return <LoadingState />;
  if (!data) return null;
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
